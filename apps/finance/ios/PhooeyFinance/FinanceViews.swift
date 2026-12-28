import Charts
import SwiftUI

extension Color {
  static let financePlum = Color(red: 75/255, green: 41/255, blue: 72/255)
  static let financePeach = Color(red: 1, green: 194/255, blue: 171/255)
  static let financeAction = Color(uiColor: UIColor { traits in
    UIColor(traits.userInterfaceStyle == .dark ? Color.financePeach : Color.financePlum)
  })
  static let ledgerGreen = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? UIColor(red: 0.57, green: 0.84, blue: 0.69, alpha: 1)
        : UIColor(red: 0.08, green: 0.36, blue: 0.25, alpha: 1)
    })
  static let ledgerRust = Color(
    uiColor: UIColor { traits in
      traits.userInterfaceStyle == .dark
        ? UIColor(red: 1, green: 0.66, blue: 0.49, alpha: 1)
        : UIColor(red: 0.62, green: 0.25, blue: 0.13, alpha: 1)
    })
}
func dateKey(_ date: Date) -> String {
  let formatter = DateFormatter()
  formatter.locale = Locale(identifier: "en_US_POSIX")
  formatter.calendar = Calendar(identifier: .gregorian)
  formatter.dateFormat = "yyyy-MM-dd"
  return formatter.string(from: date)
}
func money(_ cents: Int, _ currency: String) -> String {
  (Decimal(cents) / 100).formatted(.currency(code: currency))
}
struct ItemPage<T: Decodable>: Decodable {
  let items: [T]
  let total: Int
}
struct CashMonth: Decodable {
  let income: Int
  let expenses: Int
}
struct CashGroup: Decodable {
  let income: Int
  let expenses: Int
  let net: Int
  let months: [String: CashMonth]
}
struct CashReport: Decodable { let groups: [String: CashGroup] }
struct LedgerEntry: Decodable, Identifiable {
  let revision: Int, display_payee: String?
  var displayDate: String {
    let parts = posted.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3, let date = Calendar(identifier: .gregorian).date(
      from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return posted }
    return date.formatted(.dateTime.month(.abbreviated).day().year())
  }
  var bankName: String { merchant.flatMap { $0.isEmpty ? nil : $0 } ?? description }
  var label: String { display_payee.flatMap { $0.isEmpty ? nil : $0 } ?? bankName }
  let id: String, posted: String, description: String, currency: String, amount: Int
  let category_name: String?, account_name: String?, merchant: String?, type: String?
}
enum ReviewPeriod: String, CaseIterable, Identifiable {
  case year = "Year to date"
  case quarter = "This quarter"
  case month = "This month"
  case previous = "Last year"
  var id: Self { self }
  var bounds: (Date, Date) {
    let cal = Calendar(identifier: .gregorian)
    let now = Date()
    let year = cal.dateInterval(of: .year, for: now)!.start
    let month = cal.dateInterval(of: .month, for: now)!.start
    switch self {
    case .year: return (year, now)
    case .month: return (month, now)
    case .quarter:
      return (
        cal.date(
          byAdding: .month, value: -((cal.component(.month, from: now) - 1) % 3), to: month)!, now
      )
    case .previous:
      return (
        cal.date(byAdding: .year, value: -1, to: year)!,
        cal.date(byAdding: .day, value: -1, to: year)!
      )
    }
  }
}
struct CashPoint: Identifiable {
  let id: String, month: String, income: Int, expenses: Int
  var postedRange: ClosedRange<String>? = nil
}
private func points(_ group: CashGroup, bounds: (Date, Date)) -> [CashPoint] {
  let cal = Calendar(identifier: .gregorian)
  var month = cal.dateInterval(of: .month, for: bounds.0)!.start
  var result: [CashPoint] = []
  while month <= bounds.1 {
    let key = String(dateKey(month).prefix(7))
    let value = group.months[key]
    let next = cal.date(byAdding: .month, value: 1, to: month)!
    let end = min(cal.date(byAdding: .day, value: -1, to: next)!, bounds.1)
    result.append(
      CashPoint(
        id: key, month: month.formatted(.dateTime.month(.abbreviated)), income: value?.income ?? 0,
        expenses: value?.expenses ?? 0, postedRange: dateKey(month)...dateKey(end)))
    month = next
  }
  return result
}
struct OverviewScreen: View {
  @EnvironmentObject private var session: WorkspaceSession
  @ViewState private var period: ReviewPeriod = .year
  @Environment(\.dynamicTypeSize) private var textSize
  @ViewState private var currency = "USD"
  @ViewState private var report: CashReport?
  @ViewState private var loadedPeriod: ReviewPeriod?
  @ViewState private var loadedRange: (Date, Date)?
  @ViewState private var message: String?
  var body: some View {
    List {
      Section {
        if textSize >= .xLarge {
          Picker("Period", selection: $period) {
            ForEach(ReviewPeriod.allCases) { Text($0.rawValue).tag($0) }
          }
        } else {
          Picker("Period", selection: $period) {
            Text("Month").tag(ReviewPeriod.month)
            Text("Quarter").tag(ReviewPeriod.quarter)
            Text("YTD").tag(ReviewPeriod.year).accessibilityLabel("Year to date")
            Text("Last year").tag(ReviewPeriod.previous)
          }
          .pickerStyle(.segmented)
          .listRowInsets(EdgeInsets(top: 6, leading: 0, bottom: 6, trailing: 0))
          .listRowBackground(Color.clear)
        }
        if let groups = report?.groups, groups.count > 1 {
          Picker("Currency", selection: $currency) {
            ForEach(groups.keys.sorted(), id: \.self) { Text($0).tag($0) }
          }
        }
      }
      if let message {
        Section { RetryRow(message: message) { await load() } }
      } else if let report, let loadedRange, loadedPeriod == period {
        if let group = report.groups[currency] {
          CashSummary(group: group, currency: currency, rows: points(group, bounds: loadedRange), period: period)
        } else {
          ContentUnavailableView(
            "No cash flow this period", systemImage: "chart.xyaxis.line",
            description: Text("Choose another period to review your books."))
        }
      } else {
        ProgressView("Loading cash flow").frame(maxWidth: .infinity).padding(.vertical, 16)
      }
    }
    .listSectionSpacing(10)
    .sensoryFeedback(.selection, trigger: period)
    .navigationTitle("Overview").navigationBarTitleDisplayMode(.inline)
    .refreshable { await load() }.task(id: period) { await load() }
  }
  private func load() async {
    let requested = period
    let range = requested.bounds
    message = nil
    if loadedPeriod != requested { report = nil }
    do {
      let value: CashReport = try await session.get(
        "api/report",
        query: [
          .init(name: "from", value: dateKey(range.0)), .init(name: "to", value: dateKey(range.1)),
        ])
      guard !Task.isCancelled, requested == period else { return }
      if value.groups[currency] == nil { currency = value.groups.keys.sorted().first ?? "USD" }
      loadedRange = range
      loadedPeriod = requested
      report = value
    } catch { if !Task.isCancelled && requested == period { message = error.localizedDescription } }
  }
}
struct LedgerPair<Leading: View, Trailing: View>: View {
  @Environment(\.dynamicTypeSize) private var size
  @ViewBuilder var leading: () -> Leading
  @ViewBuilder var trailing: () -> Trailing
  var body: some View {
    ViewThatFits(in: .horizontal) {
      if !size.isAccessibilitySize {
        HStack(spacing: 12) {
          leading().fixedSize(horizontal: true, vertical: false)
          Spacer(minLength: 0)
          trailing().fixedSize(horizontal: true, vertical: false)
        }
      }
      VStack(alignment: .leading, spacing: 6) { leading(); trailing() }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .accessibilityElement(children: .combine)
  }
}

struct CashSummary: View {
  let group: CashGroup, currency: String, rows: [CashPoint]
  var period: ReviewPeriod? = nil
  @Environment(\.horizontalSizeClass) private var width
  private func metric(_ title: String, _ amount: Int, _ icon: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 4) {
        Image(systemName: icon).accessibilityHidden(true)
        Text(title)
      }.font(.subheadline.weight(.medium)).foregroundStyle(Color.financePeach)
      Text(money(amount, currency)).font(.headline).monospacedDigit().lineLimit(1).minimumScaleFactor(0.6)
    }
  }
  @ViewState private var showFigures = false
  @ViewState private var selectedMonth: String?
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  private var selected: CashPoint? { rows.first { $0.month == selectedMonth } }
  private var monthSelection: Binding<String?> {
    Binding(get: { selectedMonth }, set: { month in
      // The chart clears its transient selection on lift. Keep the last month for drill-down.
      if let month, rows.contains(where: { $0.month == month }) { selectedMonth = month }
    })
  }
  private func figures(_ row: CashPoint) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(row.month + " " + row.id.prefix(4)).font(.headline)
      LedgerPair {
        Text("Income " + money(row.income, currency)).foregroundStyle(Color.ledgerGreen)
      } trailing: {
        Text("Expenses " + money(row.expenses, currency)).foregroundStyle(Color.ledgerRust)
      }.font(.subheadline).monospacedDigit()
    }.accessibilityElement(children: .combine)
  }
  @ViewBuilder private func monthLink(_ row: CashPoint) -> some View {
    if let period, let range = row.postedRange {
      NavigationLink {
        TransactionsScreen(period: period, currency: currency, monthRange: range)
      } label: { figures(row) }
      .accessibilityHint("Opens posted transactions for this month.")
      .accessibilityIdentifier("finance.month." + row.id)
    } else { figures(row) }
  }
  @Environment(\.dynamicTypeSize) private var size
  var body: some View {
    Section {
      VStack(alignment: .leading, spacing: 16) {
        VStack(alignment: .leading, spacing: 4) {
          Text(size.isAccessibilitySize ? "Net cash flow\n" + currency : "Net cash flow · " + currency)
            .font(.headline).foregroundStyle(Color.financePeach)
          Text(money(group.net, currency)).font(.largeTitle.bold()).monospacedDigit()
            .lineLimit(1).minimumScaleFactor(0.5)
        }.accessibilityElement(children: .combine)
        Divider().overlay(Color.financePeach.opacity(0.45))
        LedgerPair {
          metric("Income", group.income, "arrow.down.left")
        } trailing: {
          metric("Expenses", group.expenses, "arrow.up.right")
        }
      }
      .fixedSize(horizontal: false, vertical: true)
      .foregroundStyle(.white).padding(.vertical, 8)
      .listRowBackground(Color.financePlum)
      if let selected {
        monthLink(selected)
      } else if let period {
        NavigationLink {
          TransactionsScreen(period: period, currency: currency)
        } label: {
          Label("View Transactions", systemImage: "list.bullet.rectangle")
            .foregroundStyle(Color.financeAction).font(.headline).frame(minHeight: 44)
        }
      }
    }
    Section {
      Picker("Chart display", selection: $showFigures) {
        Text("Chart").tag(false)
        Text("Figures").tag(true)
      }.pickerStyle(.segmented)
      if showFigures {
        ForEach(rows) { row in monthLink(row) }
      } else {
        Chart {
          ForEach(rows) { row in
            LineMark(
              x: .value("Month", row.month), y: .value("Amount", Double(row.income) / 100),
              series: .value("Series", "Income")
            )
            .foregroundStyle(by: .value("Category", "Income")).symbol(.circle)
            LineMark(
              x: .value("Month", row.month), y: .value("Amount", Double(row.expenses) / 100),
              series: .value("Series", "Expenses")
            )
            .foregroundStyle(by: .value("Category", "Expenses")).symbol(.diamond).lineStyle(
              .init(lineWidth: 2, dash: [4, 3]))
          }
          if let selected {
            RuleMark(x: .value("Selected month", selected.month))
              .foregroundStyle(Color.financeAction.opacity(0.65))
              .lineStyle(StrokeStyle(lineWidth: 1.5))
          }
        }
        .chartForegroundStyleScale(["Income": Color.ledgerGreen, "Expenses": Color.ledgerRust])
        .chartXSelection(value: monthSelection)
        .sensoryFeedback(.selection, trigger: selectedMonth)
        .chartLegend(position: .top, alignment: .leading)
        .chartXAxis {
          AxisMarks(
            values: rows.enumerated().compactMap {
              $0.offset % (rows.count > 6 ? 3 : 1) == 0 ? $0.element.month : nil
            })
        }
        .frame(height: width == .regular ? 300 : size.isAccessibilitySize ? 240 : 164)
        .listRowInsets(EdgeInsets(top: 4, leading: 12, bottom: 8, trailing: 12))
        .accessibilityLabel("Monthly income and expenses in " + currency)
        .accessibilityIdentifier("finance.cashChart")
      }
    } header: {
      HStack {
        Text("Cash flow by month")
        Spacer()
        if selected != nil {
          Button { selectedMonth = nil } label: {
            Label("Clear selection", systemImage: "xmark.circle.fill")
              .labelStyle(.iconOnly).font(.title3).frame(width: 44, height: 44)
              .contentShape(Rectangle())
          }
        }
      }.frame(minHeight: 44)
    }
    .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: selectedMonth != nil)
    .onChange(of: currency) { selectedMonth = nil }
    .onChange(of: period) { selectedMonth = nil }
    .onChange(of: showFigures) { selectedMonth = nil }
  }
}
struct RetryRow: View {
  let message: String, retry: () async -> Void
  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Label(message, systemImage: "exclamationmark.circle").font(.body)
      Button("Try Again", systemImage: "arrow.clockwise") { Task { await retry() } }
        .buttonStyle(.bordered).controlSize(.large)
    }
  }
}
private struct EntryDetails: View {
  @EnvironmentObject private var session: WorkspaceSession
  @ViewState var entry: LedgerEntry
  @ViewState private var editing: LedgerEntry?
  @ViewState private var message: String?
  var body: some View {
    List {
      if let message { RetryRow(message: message) { await reload() } }
      Section {
        VStack(alignment: .leading, spacing: 8) {
          Text(entry.label).font(.headline)
          Text(money(entry.amount, entry.currency)).font(.largeTitle.bold()).monospacedDigit()
            .lineLimit(1).minimumScaleFactor(0.5)
            .foregroundStyle(Color.financeAction)
          Text(entry.displayDate + " · " + entry.currency).foregroundStyle(.secondary)
        }.padding(.vertical, 8).accessibilityElement(children: .combine)
        if entry.type != "transfer" {
          Button("Rename Payee", systemImage: "pencil") { editing = entry }
        }
      }
      Section {
        LabeledContent("Account", value: entry.account_name ?? "—")
        LabeledContent("Category", value: entry.category_name ?? "Uncategorized")
      }
      Section("Bank record") {
        if entry.type != "transfer" && entry.bankName != entry.description {
          LabeledContent("Merchant", value: entry.bankName)
        }
        LabeledContent("Description", value: entry.description)
      }
    }
    .navigationTitle("Transaction").navigationBarTitleDisplayMode(.inline)
    .sheet(item: $editing) { EntryPayeeEditor(entry: $0) }
    .onChange(of: session.organizationRevision) { Task { await reload() } }
    .refreshable { await reload() }
  }
  private func reload() async {
    do {
      entry = try await session.get("api/transactions/" + entry.id)
      message = nil
    } catch { message = error.localizedDescription }
  }
}

private struct PostedRange: View {
  let period: ReviewPeriod
  let range: ClosedRange<String>?
  let currency: String?
  @Environment(\.dynamicTypeSize) private var size

  private var dates: String {
    guard let range else { return period.rawValue }
    let input = DateFormatter()
    input.locale = Locale(identifier: "en_US_POSIX")
    input.calendar = Calendar(identifier: .gregorian)
    input.timeZone = TimeZone(secondsFromGMT: 0)
    input.dateFormat = "yyyy-MM-dd"
    guard let start = input.date(from: range.lowerBound), let end = input.date(from: range.upperBound)
    else { return range.lowerBound + " – " + range.upperBound }
    let display = DateIntervalFormatter()
    display.calendar = input.calendar
    display.timeZone = input.timeZone
    display.dateTemplate = "yMMMd"
    return display.string(from: start, to: end)
  }

  var body: some View {
    let layout = size.isAccessibilitySize
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
      : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
    layout {
      Text("Posted").foregroundStyle(.secondary)
      if !size.isAccessibilitySize { Spacer(minLength: 0) }
      Text(dates).fontWeight(.medium).fixedSize(horizontal: false, vertical: true)
      if let currency {
        Text(currency).font(.subheadline).foregroundStyle(.secondary).fixedSize()
      }
    }
    .accessibilityElement(children: .combine)
    .accessibilityIdentifier("finance.postedRange")
  }
}

struct TransactionsScreen: View {
  @EnvironmentObject private var session: WorkspaceSession
  var period: ReviewPeriod? = nil
  var currency: String? = nil
  var monthRange: ClosedRange<String>? = nil
  @ViewState private var filter: ReviewPeriod?
  @ViewState private var rows: [LedgerEntry] = []
  @ViewState private var search = ""
  @ViewState private var page = 0
  @ViewState private var total = 0
  @ViewState private var busy = false
  @ViewState private var message: String?
  @ViewState private var requestID = UUID()
  var body: some View {
    List {
      if let period {
        PostedRange(period: period, range: monthRange, currency: currency)
      } else {
        Picker("Period", selection: $filter) {
          Text("All dates").tag(ReviewPeriod?.none)
          ForEach(ReviewPeriod.allCases) { Text($0.rawValue).tag(Optional($0)) }
        }
      }
      ForEach(rows) { entry in
        NavigationLink {
          EntryDetails(entry: entry)
        } label: {
          HStack(spacing: 12) {
          if session.merchantIcons && entry.type != "transfer" && !session.iconScope.isEmpty {
            let label = entry.label
            MerchantIcon(label: label, scope: session.iconScope, size: 36) {
              struct Lookup: Decodable { let icons: [String?] }
              let data = try await session.data("api/merchant-icons", method: "POST",
                body: JSONEncoder().encode(["names": [label]]))
              return try JSONDecoder().decode(Lookup.self, from: data).icons.first ?? nil
            } fetch: { id in
              try await session.data("api/merchant-icons/" + id)
            }
          }
          LedgerPair {
            VStack(alignment: .leading, spacing: 4) {
              Text(entry.label).font(.headline)
              Text([entry.displayDate, entry.category_name].compactMap { $0 }.joined(separator: " · "))
                .font(.subheadline).foregroundStyle(.secondary)
            }
          } trailing: {
            Text(money(entry.amount, entry.currency)).font(.body.weight(.semibold))
              .monospacedDigit().foregroundStyle(entry.amount > 0 ? Color.ledgerGreen : .primary)
          }
          .padding(.vertical, 4)
          }
        }
      }
      if let message {
        RetryRow(message: message) { await load(next: page + 1) }
      } else if busy {
        ProgressView("Loading transactions")
      } else if rows.isEmpty {
        ContentUnavailableView(
          "No transactions", systemImage: "list.bullet.rectangle",
          description: Text(search.isEmpty && filter == nil ? "No entries for this period." : "Try another date range or search."))
      } else if rows.count < total {
        Button("Load more transactions") { Task { await load(next: page + 1) } }
      }
    }
    .toolbar(period == nil ? .automatic : .hidden, for: .tabBar)
    .navigationTitle("Transactions").searchable(text: $search, prompt: "Search transactions")
    .refreshable { await load(next: 1) }
    .task(id: [search, filter?.rawValue ?? "", String(session.organizationRevision)]) {
      if !search.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
      if !Task.isCancelled { await load(next: 1) }
    }
  }
  private func load(next: Int) async {
    let key = UUID()
    requestID = key
    if next == 1 {
      rows = []
      page = 0
      total = 0
    }
    busy = true
    message = nil
    var query = [
      URLQueryItem(name: "limit", value: "50"), .init(name: "page", value: String(next)),
      .init(name: "q", value: search),
    ]
    if let period = period ?? filter {
      let range = period.bounds
      query += [
        .init(name: "from", value: monthRange?.lowerBound ?? dateKey(range.0)),
        .init(name: "to", value: monthRange?.upperBound ?? dateKey(range.1)),
        .init(name: "pending", value: "0"),
      ]
    }
    if let currency { query.append(.init(name: "currency", value: currency)) }
    do {
      let result: ItemPage<LedgerEntry> = try await session.get("api/transactions", query: query)
      guard requestID == key, !Task.isCancelled else { return }
      rows += result.items
      total = result.total
      page = next
    } catch { if requestID == key && !Task.isCancelled { message = error.localizedDescription } }
    if requestID == key { busy = false }
  }
}

#if DEBUG
  struct OverviewPreview: PreviewProvider {
    static var previews: some View {
      let months = [
        CashPoint(id: "2026-01", month: "Jan", income: 420000, expenses: 100000),
        CashPoint(id: "2026-02", month: "Feb", income: 360000, expenses: 125000),
        CashPoint(id: "2026-03", month: "Mar", income: 505000, expenses: 105000),
      ]
      let group = CashGroup(income: 1_285_000, expenses: 330000, net: 955000, months: [:])
      return NavigationStack {
        List { CashSummary(group: group, currency: "USD", rows: months) }.navigationTitle(
          "Overview")
      }
    }
  }
#endif
