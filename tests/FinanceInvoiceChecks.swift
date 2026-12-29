// Compile with FinanceSignIn.swift and InvoiceDraft.swift on macOS. All responses are synthetic.
import Foundation

@main
@MainActor
struct FinanceInvoiceChecks {
  static let first: InvoiceFields = ["notes": .text("First draft")]
  static let edited: InvoiceFields = ["notes": .text("Updated draft")]

  static func invoice(
    _ fields: InvoiceFields, revision: Int = 1, status: String = "draft", archived: Bool = false
  ) -> NativeInvoice {
    NativeInvoice(
      id: "test", number: "", status: status, revision: revision, document: fields,
      archivedAt: archived ? "2026-12-01" : nil, overdue: nil,
      totals: .init(subtotal: 100, total: 100, balanceDue: 100))
  }

  static func rejects(_ status: Int, _ operation: () async throws -> Void) async throws {
    do {
      try await operation()
      fatalError("Expected a rejected save")
    } catch let error as WorkspaceError {
      precondition(error.status == status)
    }
  }

  // A rejected issue followed by Save draft must only send the updated draft.
  static func rejectedIssue() async throws {
    let draft = InvoiceDraft(record: nil, document: first)
    var rejectedKey: String?
    try await rejects(401) {
      try await draft.save(issue: true, didSave: { _ in fatalError() }) { path, method, body, key in
        precondition(path == "invoices" && method == "POST" && body["status"] == .text("draft"))
        rejectedKey = key
        throw WorkspaceError.sessionExpired
      }
    }
    draft.document = edited
    try await draft.save(issue: false, didSave: { _ in }) { path, method, body, key in
      precondition(path == "invoices" && method == "POST" && body["status"] == .text("draft"))
      precondition(body["notes"] == edited["notes"] && key != nil && key != rejectedKey)
      return invoice(edited)
    }
    precondition(draft.record?.status == "draft" && !draft.dirty)
  }

  // If only the final issue step expired, edit the saved draft in place.
  static func rejectedIssueAfterCreation() async throws {
    let draft = InvoiceDraft(record: nil, document: first)
    try await rejects(401) {
      try await draft.save(issue: true, didSave: { _ in }) { path, method, body, key in
        precondition(method == "POST")
        if path == "invoices" {
          precondition(key != nil && body["status"] == .text("draft"))
          return invoice(first)
        }
        precondition(path == "invoices/test/issue" && body == ["revision": .number(1)])
        throw WorkspaceError.sessionExpired
      }
    }
    draft.document = edited
    try await draft.save(issue: false, didSave: { _ in }) { path, method, body, key in
      precondition(path == "invoices/test" && method == "PUT" && key == nil)
      precondition(body["notes"] == edited["notes"] && body["revision"] == .number(1))
      return invoice(edited, revision: 2)
    }
    precondition(draft.record?.status == "draft" && draft.record?.revision == 2)
  }

  // A request with an unknown outcome may only replay a draft under the original key.
  static func loseCreateResponse(_ draft: InvoiceDraft) async throws -> String {
    var savedKey: String?
    do {
      try await draft.save(issue: true, didSave: { _ in fatalError() }) { path, method, body, key in
        precondition(path == "invoices" && method == "POST" && body["status"] == .text("draft"))
        savedKey = key
        throw URLError(.timedOut)
      }
      fatalError("Expected timeout")
    } catch let error as URLError {
      precondition(error.code == .timedOut)
    }
    return savedKey!
  }

  static func retryAsDraft() async throws {
    let draft = InvoiceDraft(record: nil, document: first)
    let savedKey = try await loseCreateResponse(draft)
    draft.document = edited
    try await rejects(401) {
      try await draft.save(issue: false, didSave: { _ in fatalError() }) { _, _, _, key in
        precondition(key == savedKey)
        throw WorkspaceError.sessionExpired
      }
    }
    var requests = 0
    try await draft.save(issue: false, didSave: { _ in }) { path, method, body, key in
      requests += 1
      if requests == 1 {
        precondition(path == "invoices" && method == "POST" && key == savedKey)
        precondition(body["notes"] == first["notes"] && body["status"] == .text("draft"))
        return invoice(first)
      }
      precondition(path == "invoices/test" && method == "PUT" && key == nil)
      precondition(body["revision"] == .number(1) && body["notes"] == edited["notes"])
      return invoice(edited, revision: 2)
    }
    precondition(requests == 2 && draft.record?.status == "draft" && !draft.dirty)
    try await draft.save(issue: true, didSave: { _ in }) { path, method, body, key in
      precondition(path == "invoices/test/issue" && method == "POST" && key == nil)
      precondition(body == ["revision": .number(2)])
      return invoice(edited, revision: 3, status: "issued")
    }
    precondition(draft.record?.status == "issued")
  }

  static func interveningChange() async throws {
    let other: InvoiceFields = ["notes": .text("Other device")]
    for remote in [
      invoice(other, revision: 2), invoice(other, status: "issued"), invoice(other, archived: true),
    ] {
      let draft = InvoiceDraft(record: nil, document: first)
      let savedKey = try await loseCreateResponse(draft)
      draft.document = edited
      try await rejects(409) {
        try await draft.save(issue: false, didSave: { _ in fatalError() }) { path, method, _, key in
          precondition(path == "invoices" && method == "POST" && key == savedKey)
          return remote
        }
      }
      precondition(draft.reloadID == remote.id && draft.dirty && draft.document == edited)
      // Pressing Issue or Save again cannot bypass the confirmed reload.
      for issue in [true, false] {
        try await rejects(409) {
          try await draft.save(issue: issue, didSave: { _ in fatalError() }) { _, _, _, _ in
            fatalError("Unexpected write over a conflicting draft")
          }
        }
      }
      draft.reload(remote)
      precondition(draft.reloadID == nil && draft.document == other && !draft.dirty)
    }
  }

  static func cancelSignIn() {
    let draft = InvoiceDraft(record: invoice(first), document: first)
    draft.document = edited
    draft.showSignIn = true
    var cleared = false
    draft.signInCancellation.perform { cleared = true }
    precondition(!cleared && !draft.showSignIn)
    precondition(draft.document == edited && draft.dirty && draft.record?.revision == 1)
    SignInCancellation.signOut.perform { cleared = true }
    precondition(cleared)
  }

  static func invoiceStatus() throws {
    for (status, flag, expected) in [
      ("issued", ",\"overdue\":true", "overdue"),
      ("issued", ",\"overdue\":false", "issued"),
      ("issued", "", "issued"),
      ("paid", ",\"overdue\":true", "paid"),
    ] {
      let response = """
        {"id":"test","number":"INV-1","status":"\(status)","revision":1,"document":{},
         "totals":{"subtotal":100,"total":100,"balanceDue":100}\(flag)}
        """
      let record = try JSONDecoder().decode(NativeInvoice.self, from: Data(response.utf8))
      precondition(record.status == status && record.displayStatus == expected)
    }
  }

  static func main() async throws {
    try invoiceStatus()
    try await rejectedIssue()
    try await rejectedIssueAfterCreation()
    try await retryAsDraft()
    try await interveningChange()
    cancelSignIn()
    print("Finance invoice checks passed")
  }
}
