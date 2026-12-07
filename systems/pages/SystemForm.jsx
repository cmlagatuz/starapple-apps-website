import { useState } from "react";
import Field from "../components/Field.jsx";
import { useToast } from "../components/Toast.jsx";
import { SECTIONS, ALL_FIELDS, URL_KEYS, newRecordDefaults } from "../../backend/system-schema.mjs";
import { safeUrl, today } from "../utils.js";

export default function SystemForm({ id, initial, save }) {
  const [key] = useState(() => id || crypto.randomUUID());
  const [revision] = useState(initial?.revision || 0);
  const [error, setError] = useState("");
  const toast = useToast();
  const editing = Boolean(id);
  const back = editing ? `#systems/detail/${id}` : "#systems";

  const [d, setD] = useState(() => ({ ...newRecordDefaults(today()), ...(initial || {}) }));
  const [features, setFeatures] = useState(() => (initial?.features?.length ? initial.features : [""]));
  const [updates, setUpdates] = useState(() => initial?.updates || []);
  const [busy, setBusy] = useState(false);

  const setField = (k, v) => setD((p) => ({ ...p, [k]: v }));
  const setFeat = (i, v) => setFeatures((p) => p.map((x, j) => (j === i ? v : x)));
  const setUpd = (i, k, v) => setUpdates((p) => p.map((x, j) => (j === i ? { ...x, [k]: v } : x)));

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    const rec = {};
    ALL_FIELDS.forEach(([k]) => { rec[k] = String(d[k] ?? "").trim(); });
    for (const k of URL_KEYS) {
      if (rec[k] && !safeUrl(rec[k])) { toast("URLs must start with http:// or https://"); return; }
    }
    rec.features = features.map((x) => x.trim()).filter(Boolean);
    rec.updates = updates
      .map((u) => ({ date: u.date || "", change: (u.change || "").trim(), version: (u.version || "").trim() }))
      .filter((u) => u.change);


    setBusy(true);
    try {
      await save(key, revision, rec);
      toast("Saved ✓");
      location.hash = `systems/detail/${key}`;
    } catch (err) {
      setError("Save failed: " + err.message);
      setBusy(false);
    }
  }

  return (
    <>
      <p><a href={back}>← Cancel</a></p>
      <h1>{editing ? "Edit" : "Add new"} system / website</h1>

      <form onSubmit={submit}>
        {SECTIONS.map((sec) => (
          <section className="card section" key={sec.id}>
            <h2>{sec.title}</h2>

            {sec.special === "features" && (
              <>
                {features.map((f, i) => (
                  <div className="feat-row" key={i}>
                    <input aria-label={`Feature ${i + 1}`} value={f} placeholder="e.g. Online appointment booking" onChange={(e) => setFeat(i, e.target.value)} />
                    <button type="button" className="btn danger sm" onClick={() => setFeatures((p) => p.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
                <button type="button" className="btn sm" onClick={() => setFeatures((p) => [...p, ""])}>+ Add feature</button>
              </>
            )}

            {sec.special === "updates" && (
              <>
                {updates.map((u, i) => (
                  <div className="dyn-row" key={i}>
                    <input aria-label="Update date" type="date" value={u.date || ""} onChange={(e) => setUpd(i, "date", e.target.value)} />
                    <input aria-label="What changed" placeholder="What changed" value={u.change || ""} onChange={(e) => setUpd(i, "change", e.target.value)} />
                    <input aria-label="Update version" placeholder="Version" value={u.version || ""} onChange={(e) => setUpd(i, "version", e.target.value)} />
                    <button type="button" className="btn danger sm" onClick={() => setUpdates((p) => p.filter((_, j) => j !== i))}>✕</button>
                  </div>
                ))}
                <button type="button" className="btn sm"
                  onClick={() => setUpdates((p) => [...p, { date: today(), change: "", version: "" }])}>+ Add update</button>
              </>
            )}

            {sec.fields && (
              <div className="form-grid">
                {sec.fields.map((def) => (
                  <Field key={def[0]} def={def} value={d[def[0]]} onChange={setField} />
                ))}
              </div>
            )}
          </section>
        ))}

        {error && <p role="alert">{error}</p>}
        <div className="form-actions">
          <a className="btn" href={back}>Cancel</a>
          <button className="btn primary" type="submit" disabled={busy}>{editing ? "Save changes" : "Save"}</button>
        </div>
      </form>
    </>
  );
}
