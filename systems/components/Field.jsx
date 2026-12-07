// Renders one schema field: [key, label, type, extra]
export default function Field({ def, value, onChange }) {
  const [key, label, type, extra] = def;
  const options = Array.isArray(extra) ? extra : null;
  const o = !options && extra ? extra : {};
  const common = { name: key, value: value ?? "", onChange: (e) => onChange(key, e.target.value) };

  let input;
  if (type === "select") {
    input = (
      <select {...common}>
        {key === "dbType" && <option value="">Select database type</option>}
        {options.map((x) => <option key={x}>{x}</option>)}
      </select>
    );
  } else if (type === "textarea") {
    input = <textarea {...common} placeholder={o.placeholder || ""} />;
  } else {
    input = <input {...common} type={type} required={o.required} placeholder={o.placeholder || (type === "url" ? "https://" : "")} />;
  }

  return (
    <label className={o.full ? "full" : ""}>
      {label}{o.hint && <> <span className="hint">{o.hint}</span></>}
      {input}
    </label>
  );
}
