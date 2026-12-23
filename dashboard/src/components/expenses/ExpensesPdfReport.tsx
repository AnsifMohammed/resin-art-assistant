import { Document, Page, StyleSheet, Text, View, pdf } from "@react-pdf/renderer";
import type { ExpenseEntry, ExpenseSummaryResponse } from "../../types/expenses.ts";

const styles = StyleSheet.create({
  page: { padding: 32, fontSize: 9, color: "#1F2937", fontFamily: "Helvetica" },
  title: { fontSize: 18, fontWeight: "bold", marginBottom: 4 },
  subtitle: { fontSize: 9, color: "#6B7280", marginBottom: 16 },
  kpiRow: { flexDirection: "row", gap: 8, marginBottom: 16 },
  kpiCard: { flex: 1, padding: 8, borderRadius: 6, borderWidth: 1, borderColor: "#E5E7EB", backgroundColor: "#F9FAFB" },
  kpiLabel: { fontSize: 8, color: "#6B7280", marginBottom: 2 },
  kpiValue: { fontSize: 12, fontWeight: "bold" },
  tableHeader: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: "#D1D5DB",
    backgroundColor: "#F3F4F6",
    paddingVertical: 5,
    paddingHorizontal: 4,
    fontWeight: "bold",
  },
  row: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: "#E5E7EB",
    paddingVertical: 4,
    paddingHorizontal: 4,
  },
  colDate: { width: "13%" },
  colType: { width: "10%" },
  colCat: { width: "20%" },
  colTitle: { width: "27%" },
  colStatus: { width: "12%" },
  colAmount: { width: "18%", textAlign: "right" },
});

const fmt = (n: number) => `Rs. ${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function ExpensesPdfDoc({
  entries,
  summary,
  rangeLabel,
}: {
  entries: ExpenseEntry[];
  summary: ExpenseSummaryResponse;
  rangeLabel: string;
}) {
  return (
    <Document>
      <Page size="A4" style={styles.page}>
        <Text style={styles.title}>Expenses &amp; Ledger Report</Text>
        <Text style={styles.subtitle}>Period: {rangeLabel} · Entries: {entries.length}</Text>

        <View style={styles.kpiRow}>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>Total Income / Sales</Text>
            <Text style={{ ...styles.kpiValue, color: "#059669" }}>{fmt(summary.totalIncome)}</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>Total Expenses</Text>
            <Text style={{ ...styles.kpiValue, color: "#DC2626" }}>{fmt(summary.totalExpense)}</Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>Net Profit / Loss</Text>
            <Text style={{ ...styles.kpiValue, color: summary.netProfit >= 0 ? "#059669" : "#DC2626" }}>
              {fmt(summary.netProfit)}
            </Text>
          </View>
          <View style={styles.kpiCard}>
            <Text style={styles.kpiLabel}>Order Sales (Separate)</Text>
            <Text style={styles.kpiValue}>{fmt(summary.orderSalesTotal)}</Text>
          </View>
        </View>

        <View style={styles.tableHeader}>
          <Text style={styles.colDate}>Date</Text>
          <Text style={styles.colType}>Type</Text>
          <Text style={styles.colCat}>Category</Text>
          <Text style={styles.colTitle}>Title</Text>
          <Text style={styles.colStatus}>Status</Text>
          <Text style={styles.colAmount}>Amount</Text>
        </View>

        {entries.map((e) => (
          <View key={e.id} style={styles.row} wrap={false}>
            <Text style={styles.colDate}>{e.entryDate}</Text>
            <Text style={styles.colType}>{e.type === "income" ? "Income" : "Expense"}</Text>
            <Text style={styles.colCat}>{e.categoryName}</Text>
            <Text style={styles.colTitle}>{e.title}</Text>
            <Text style={styles.colStatus}>{e.status}</Text>
            <Text style={{ ...styles.colAmount, color: e.type === "income" ? "#059669" : "#DC2626" }}>
              {e.type === "income" ? "+" : "-"}
              {fmt(e.amount)}
            </Text>
          </View>
        ))}
      </Page>
    </Document>
  );
}

export async function downloadExpensesPdf(opts: {
  entries: ExpenseEntry[];
  summary: ExpenseSummaryResponse;
  rangeLabel: string;
}): Promise<void> {
  const blob = await pdf(
    <ExpensesPdfDoc entries={opts.entries} summary={opts.summary} rangeLabel={opts.rangeLabel} />,
  ).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `expenses-ledger-${opts.rangeLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
