export const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");

export function fmtDate(d) {
  if (!d) return "";
  const t = new Date(d + "T00:00:00");
  return isNaN(t) ? d : t.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
}

export const badgeClass = (s) =>
  ({ Live: "b-live", "In Progress": "b-progress", Demo: "b-demo", Archived: "b-archived" }[s] || "b-archived");

export function downloadJson(obj, filename) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: filename });
  a.click();
  URL.revokeObjectURL(a.href);
}
