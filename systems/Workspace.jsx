import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Dashboard from "./pages/Dashboard.jsx";
import SystemDetail from "./pages/SystemDetail.jsx";
import SystemForm from "./pages/SystemForm.jsx";
import { ToastProvider } from "./components/Toast.jsx";
import { downloadJson, today } from "./utils.js";
import "./styles/layout.css";
import "./styles/components.css";
import "./styles/founders.css";

function Workspace({ admin }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [hash, setHash] = useState(location.hash);
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const pending = ++sequence.current;
    try {
      const result = await admin("systems");
      if (pending === sequence.current) { setItems(result.items); setError(""); }
    } catch (err) {
      if (pending === sequence.current) {
        if (err.status === 401 || err.status === 403) setItems(null);
        setError(err.message);
      }
    }
  }, [admin]);

  useEffect(() => {
    refresh();
    function changeView() { setHash(location.hash); }
    function refreshVisible() { if (!document.hidden) refresh(); }
    window.addEventListener("hashchange", changeView);
    window.addEventListener("focus", refreshVisible);
    const timer = setInterval(refreshVisible, 30000);
    return () => {
      sequence.current++;
      window.removeEventListener("hashchange", changeView);
      window.removeEventListener("focus", refreshVisible);
      clearInterval(timer);
    };
  }, [refresh]);

  async function save(id, revision, record) {
    const { item } = await admin("systems", { action: "save", id, revision, record });
    sequence.current++;
    setItems(old => ({ ...old, [id]: item }));
  }
  async function remove(id, revision) {
    await admin("systems", { action: "delete", id, revision });
    sequence.current++;
    setItems(old => { const next = { ...old }; delete next[id]; return next; });
  }
  const [, view, rawId] = hash.split("/");
  const id = /^[a-f0-9-]{36}$/i.test(rawId || "") ? rawId : undefined;
  const list = !["new", "edit", "detail"].includes(view);
  return <>
    {error && <p role="alert">{error} <button className="btn sm" onClick={refresh}>Retry</button></p>}
    {!items ? (!error && <p role="status">Loading systems…</p>) : <>
      {list && <div className="system-actions">
        <a className="btn primary" href="#systems/new">Add system</a>
        <button className="btn" onClick={() => {
          const backup = Object.fromEntries(Object.entries(items).map(([key, {revision, ...record}]) => [key, record]));
          downloadJson(backup, `systems-backup-${today()}.json`);
        }}>Download backup</button>
      </div>}
      {list ? <Dashboard items={items} /> : view === "detail" ? <SystemDetail id={id} items={items} remove={remove} />
        : view === "edit" && !items[id] ? <p>System not found. <a href="#systems">View systems</a></p>
        : <SystemForm key={id || "new"} id={id} initial={items[id]} save={save} />}
    </>}
  </>;
}

export function mountSystems(host, admin) {
  const shadow = host.attachShadow({ mode: "open" });
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "/assets/founder-systems.css";
  const container = document.createElement("div");
  shadow.append(css, container);
  const root = createRoot(container);
  root.render(<ToastProvider><Workspace admin={admin} /></ToastProvider>);
  return () => root.unmount();
}
