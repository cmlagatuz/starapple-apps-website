import Badges from "./Badges.jsx";
import { fmtDate } from "../utils.js";

export default function SystemCard({ id, item }) {
  return (
    <a className="card sys-card" href={`#systems/detail/${id}`}>
      <Badges item={item} />
      <h3>{item.name}</h3>
      <div className="meta">
        {item.clientName || "No client"}
        {item.lastUpdated ? ` · Updated ${fmtDate(item.lastUpdated)}` : ""}
      </div>
      {item.purpose && <p className="purpose">{item.purpose}</p>}
    </a>
  );
}
