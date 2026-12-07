import { badgeClass } from "../utils.js";

export default function Badges({ item }) {
  return (
    <div className="row-top">
      <span className={`badge ${badgeClass(item.status)}`}>{item.status || "—"}</span>
      <span className="badge b-type">{item.type || "—"}</span>
      {item.version && <span className="meta">v{item.version}</span>}
    </div>
  );
}
