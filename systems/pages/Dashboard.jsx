import { useMemo, useState } from "react";
import SystemCard from "../components/SystemCard.jsx";
import { STATUSES, TYPES } from "../../backend/system-schema.mjs";

export default function Dashboard({ items }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("All");
  const [type, setType] = useState("All");

  const list = useMemo(() => Object.entries(items), [items]);
  const count = (fn) => list.filter(([, s]) => fn(s)).length;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return list
      .filter(([, s]) => (status === "All" || s.status === status) && (type === "All" || s.type === type))
      .filter(([, s]) => !needle || [s.name, s.clientName, s.status, s.type].some((v) => String(v || "").toLowerCase().includes(needle)))
      .sort((a, b) => (b[1].updatedAt || 0) - (a[1].updatedAt || 0));
  }, [list, q, status, type]);

  return (
    <>
      <div className="stats">
        <div className="card stat"><b>{count((s) => s.type === "System")}</b><span>Systems</span></div>
        <div className="card stat"><b>{count((s) => s.type === "Website")}</b><span>Websites</span></div>
        <div className="card stat live"><b>{count((s) => s.status === "Live")}</b><span>Live</span></div>
        <div className="card stat prog"><b>{count((s) => s.status === "In Progress")}</b><span>In progress</span></div>
      </div>

      <div className="toolbar">
        <input aria-label="Search systems" type="search" placeholder="Search name, client, or status…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label="System type" value={type} onChange={(e) => setType(e.target.value)}>
          <option>All</option>
          {TYPES.map((t) => <option key={t}>{t}</option>)}
        </select>
        <div className="chips">
          {["All", ...STATUSES].map((s) => (
            <button key={s} aria-pressed={status === s} className={"chip" + (status === s ? " active" : "")} onClick={() => setStatus(s)}>{s}</button>
          ))}
        </div>
      </div>

      {!list.length ? (
        <div className="card empty">
          No systems yet.<br /><br />
          <a className="btn primary" href="#systems/new">+ Add your first one</a>
        </div>
      ) : !rows.length ? (
        <div className="card empty">No matches.</div>
      ) : (
        <div className="grid">
          {rows.map(([id, s]) => <SystemCard key={id} id={id} item={s} />)}
        </div>
      )}
    </>
  );
}
