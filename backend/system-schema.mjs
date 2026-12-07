const COMPANY = "StarApple Apps LLC";

export const TYPES = ["System", "Website", "Booking", "Demo"];
export const STATUSES = ["Live", "In Progress", "Demo", "Archived"];
export const DB_TYPES = ["Firebase Realtime Database", "Local", "Hybrid Local + Cloud"];

// [key, label, input type, extra]
// extra: options array (select) or { hint, full, placeholder, required }
export const SECTIONS = [
  { id: "who", title: "A. Who Made It", fields: [
    ["madeBy", "Made by", "text"],
    ["devName", "Developer name / brand", "text"],
    ["clientName", "Client / Clinic name", "text"],
    ["clientGmail", "Client Gmail", "email"],
    ["clientMessenger", "Client Messenger", "text"],
    ["clientPhone", "Client Phone", "tel"],
    ["dateStarted", "Date started", "date"],
    ["dateLaunched", "Date launched", "date"],
    ["lastUpdated", "Last updated", "date"],
  ]},
  { id: "identity", title: "B. System / Website Identity", fields: [
    ["name", "System / Website name *", "text", { required: true }],
    ["version", "Version", "text", { placeholder: "e.g. 1.0.0" }],
    ["type", "Type", "select", TYPES],
    ["status", "Status", "select", STATUSES],
    ["price", "Price / Package", "text"],
    ["purpose", "Purpose", "textarea", { full: true }],
  ]},
  { id: "stack", title: "C. What Was Used", fields: [
    ["frontend", "Frontend", "text", { placeholder: "React, Vite" }],
    ["backend", "Backend", "text"],
    ["hosting", "Hosting", "text", { placeholder: "Vercel" }],
    ["auth", "Authentication", "text"],
    ["apis", "SMS / APIs", "text"],
    ["otherTools", "Other tools", "text"],
  ]},
  { id: "db", title: "D. Database Details", fields: [
    ["dbName", "Database name", "text"],
    ["dbType", "Database type", "select", DB_TYPES],
    ["fbProject", "Firebase project name", "text"],
    ["fbUrl", "Firebase project URL", "url"],
    ["dbTables", "Main tables / data", "textarea", { full: true, placeholder: "Patients, Appointments, Invoices, Bills, Staff…" }],
    ["dbStructure", "Data structure notes", "textarea", { full: true }],
    ["dbBackup", "Backup / Sync notes", "textarea", { full: true }],
  ]},
  { id: "features", title: "E. Features List", special: "features" },
  { id: "access", title: "F. Access Details", fields: [
    ["liveUrl", "Live URL", "url"],
    ["adminUrl", "Admin URL", "url"],
    ["portalUrl", "Patient Portal URL", "url"],
    ["demoUrl", "Demo URL", "url"],
    ["credLocation", "Where credentials are saved", "text", { full: true, hint: "Location only (e.g. “Bitwarden › Starapple vault”). Never type the password here." }],
  ]},
  { id: "deploy", title: "G. Deployment Details", fields: [
    ["vercelProject", "Vercel project name", "text"],
    ["domain", "Domain", "text"],
    ["lastDeploy", "Last deploy date", "date"],
    ["envVars", "Environment variables list", "textarea", { full: true, hint: "Variable NAMES only, one per line. Never the values." }],
    ["knownIssues", "Known issues / fixes", "textarea", { full: true }],
  ]},
  { id: "updates", title: "H. Updates Log", special: "updates" },
];

export const ALL_FIELDS = SECTIONS.flatMap(s => s.fields || []);
export const URL_KEYS = ["fbUrl", "liveUrl", "adminUrl", "portalUrl", "demoUrl"];
export const DATE_KEYS = ["dateStarted", "dateLaunched", "lastUpdated", "lastDeploy"];

export const newRecordDefaults = (todayStr) => ({
  devName: COMPANY, type: "System", status: "In Progress", lastUpdated: todayStr,
});
