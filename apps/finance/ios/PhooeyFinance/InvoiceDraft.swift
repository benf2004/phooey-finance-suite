import Foundation
import Observation

// Carry the complete document through a mobile edit, including branding, tax and custom fields.
indirect enum InvoiceValue: Codable, Equatable {
  case text(String)
  case number(Decimal)
  case object([String: Self])
  case array([Self])
  case flag(Bool)
  case null

  init(from decoder: Decoder) throws {
    let c = try decoder.singleValueContainer()
    if c.decodeNil() {
      self = .null
    } else if let s = try? c.decode(String.self) {
      self = .text(s)
    } else if let b = try? c.decode(Bool.self) {
      self = .flag(b)
    } else if let n = try? c.decode(Decimal.self) {
      self = .number(n)
    } else if let a = try? c.decode([Self].self) {
      self = .array(a)
    } else {
      self = .object(try c.decode([String: Self].self))
    }
  }
  func encode(to encoder: Encoder) throws {
    var c = encoder.singleValueContainer()
    switch self {
    case .text(let s): try c.encode(s)
    case .number(let n): try c.encode(n)
    case .flag(let b): try c.encode(b)
    case .array(let a): try c.encode(a)
    case .object(let o): try c.encode(o)
    case .null: try c.encodeNil()
    }
  }
  var text: String {
    if case .text(let s) = self { return s }
    return ""
  }
  var object: [String: Self] {
    if case .object(let o) = self { return o }
    return [:]
  }
  var array: [Self] {
    if case .array(let a) = self { return a }
    return []
  }
}
typealias InvoiceFields = [String: InvoiceValue]
struct NativeInvoice: Decodable, Identifiable {
  let id: String, number: String, status: String, revision: Int, document: InvoiceFields
  let archivedAt: String?
  let overdue: Bool?
  var displayStatus: String { status == "issued" && overdue == true ? "overdue" : status }
  let totals: Totals
  struct Totals: Decodable { let subtotal: Int, total: Int, balanceDue: Int }
  var currency: String { document["currency"]?.text ?? "USD" }
  var customer: String {
    let name = document["billTo"]?.object["name"]?.text ?? ""
    return name.isEmpty ? "Unassigned customer" : name
  }
  var title: String { number.isEmpty ? "Draft invoice" : number }
}

@MainActor @Observable
final class InvoiceDraft {
  private(set) var record: NativeInvoice?
  private(set) var original: InvoiceFields
  var document: InvoiceFields
  var dirty: Bool { document != original }
  var showSignIn = false
  var signInCancellation: SignInCancellation {
    .dismiss("Back to Invoice") { self.showSignIn = false }
  }

  // Keep the ID for confirmed reload only. A replay can return another editor's
  // revision, which must never become the base of a local write automatically.
  private(set) var reloadID: String?
  private var pending: (key: String, document: InvoiceFields)?

  init(record: NativeInvoice?, document: InvoiceFields) {
    self.record = record
    self.original = document
    self.document = document
  }

  func reload(_ invoice: NativeInvoice) {
    reloadID = nil
    record = invoice
    original = invoice.document
    document = invoice.document
  }

  private func checkDraft(_ invoice: NativeInvoice, revision: Int) throws {
    guard invoice.status == "draft", invoice.archivedAt == nil, invoice.revision == revision else {
      reloadID = invoice.id
      throw WorkspaceError("The invoice changed elsewhere. Reload it before saving.", status: 409)
    }
  }

  func save(
    issue: Bool, didSave: (NativeInvoice) -> Void,
    request: (String, String, InvoiceFields, String?) async throws -> NativeInvoice
  ) async throws {
    guard reloadID == nil else {
      throw WorkspaceError("Reload the saved invoice before saving.", status: 409)
    }
    if record == nil {
      // A lost response is safe to replay with the same key and exact draft.
      // Issuance is always a separate, revision-checked action.
      let retry = pending != nil
      let creation = pending ?? (key: UUID().uuidString, document: document)
      pending = creation
      var fields = creation.document
      fields["status"] = .text("draft")
      let created: NativeInvoice
      do {
        created = try await request("invoices", "POST", fields, creation.key)
      } catch {
        // A rejected first submission was never saved. A 401 during recovery,
        // however, says nothing about the outcome of the original request.
        if let status = (error as? WorkspaceError)?.status,
          (!retry && (400..<500).contains(status) && status != 408) || [400, 413, 422].contains(status)
        {
          pending = nil
        }
        throw error
      }
      pending = nil
      try checkDraft(created, revision: 1)
      record = created
      original = created.document
      if document == creation.document { document = created.document }
      didSave(created)
    }
    if let saved = record, dirty {
      var fields = document
      fields["revision"] = .number(Decimal(saved.revision))
      let updated = try await request("invoices/" + saved.id, "PUT", fields, nil)
      try checkDraft(updated, revision: saved.revision + 1)
      reload(updated)
      didSave(updated)
    }
    if issue, let saved = record {
      let issued = try await request(
        "invoices/" + saved.id + "/issue", "POST",
        ["revision": .number(Decimal(saved.revision))], nil)
      reload(issued)
      didSave(issued)
    }
  }
}
