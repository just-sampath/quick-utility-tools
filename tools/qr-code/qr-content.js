const SCHEME = /^[a-z][a-z0-9+-]*:(?!\d)|^(?:tel|sms|smsto|mailto|geo):|^[a-z][a-z0-9+.-]*:\/\//i;
const SHORT_LINKS = /^(bit\.ly|tinyurl\.com|t\.co|goo\.gl|is\.gd|cutt\.ly|rb\.gy|ow\.ly|rebrand\.ly|shorturl\.at)$/;
const HIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

function parseUrl(text) {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

export function linkText(input) {
  const typed = input.trim();
  if (!typed) return { error: "Type or paste a link first." };
  if (/\s/.test(typed)) return { error: "A link can't have spaces in it. Remove them, or choose Text instead." };
  const text = SCHEME.test(typed) ? typed : "https://" + typed.replace(/^\/+/, "");
  if (!parseUrl(text) || (/^https?:/i.test(text) && !/^https?:\/\/[^/]*[^/.]/i.test(text))) {
    return { error: "This doesn't look like a link. Check it, or choose Text instead." };
  }
  return { text, added: text !== typed };
}

const escapeWifi = (value) => value.replace(/[\\;,":]/g, "\\$&");

export function wifiText({ name, password, security, hidden }) {
  if (!name) return { error: "Type the network name first." };
  if (new TextEncoder().encode(name).length > 32) return { error: "This network name is too long. The limit is 32 letters, or fewer in scripts like Telugu and Hindi." };
  if (security !== "nopass" && !password) return { error: "Type the Wi-Fi password, or choose No password." };
  const secret = security === "nopass" ? "" : `P:${escapeWifi(password)};`;
  const note = security === "WPA" && password.length < 8 ? "This password has fewer than 8 characters, and WPA passwords are normally longer. Check it before you print the code." : "";
  return { text: `WIFI:T:${security};S:${escapeWifi(name)};${secret}${hidden ? "H:true;" : ""};`, note };
}

const ZERO_WIDTH = /[\u200b\u200e\u200f\ufeff]/g;
const UPI_ID = /^[a-z0-9][a-z0-9._-]{0,253}@[a-z][a-z0-9]{1,63}$/i;
const UPI_LIMIT = 100000;

export function upiAmount(input) {
  const raw = input.replace(ZERO_WIDTH, "").trim();
  if (!raw) return { value: "" };
  const typed = raw.replace(/^(?:₹|rs\.?|inr)\s*/i, "");
  if (!/^\d[\d,]*(\.\d*)?$|^\.\d+$/.test(typed)) return { error: "Type the amount as a number, for example 250 or 1,499.50." };
  const [rawWhole, paise = ""] = typed.split(".");
  if (rawWhole.includes(",") && !/^(?:\d{1,2}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)$/.test(rawWhole)) {
    return { error: "Type the amount as a number, for example 250 or 1,499.50. Use a dot (.) for paise, not a comma." };
  }
  const whole = rawWhole.replace(/,/g, "");
  if (whole.replace(/^0+/, "").length > 9) return { error: "This amount is too large. Type a smaller number." };
  if (paise.length > 2) return { error: "An amount can have at most 2 digits after the point." };
  const value = `${BigInt(whole || "0")}.${paise.padEnd(2, "0")}`;
  if (Number(value) <= 0) return { error: "The amount has to be more than ₹0. Leave it empty to let the payer type it." };
  return { value };
}

function validUpiId(payee) {
  if (payee.length > 255 || !UPI_ID.test(payee)) return false;
  const local = payee.slice(0, payee.indexOf("@"));
  return !local.includes("..") && !/[._-]$/.test(local);
}

export function upiText({ id, name, amount, note }) {
  const payee = id.replace(ZERO_WIDTH, "").trim();
  const shown = name.replace(HIDDEN, "").trim().replace(/\s+/g, " ");
  const memo = note.replace(HIDDEN, "").trim().replace(/\s+/g, " ");
  if (!payee) return { error: "Type the UPI ID that should receive the money." };
  if (!validUpiId(payee)) return { error: "This doesn't look like a UPI ID. It has a name, an @ and the bank's part, for example 9876543210@ybl or shop@okaxis, with no spaces. Your payment app shows yours on its profile page." };
  if (!shown) return { error: "Type the name to show to the payer." };
  if ([...shown].length > 99) return { error: "This name is too long. Keep it under 100 characters." };
  if ([...memo].length > 50) return { error: "This note is too long. Some payment apps cut notes after 50 characters, so keep it to 50." };
  const sum = upiAmount(amount);
  if (sum.error) return { error: sum.error };
  const parts = [`pa=${payee}`, `pn=${encodeURIComponent(shown)}`];
  if (sum.value) parts.push(`am=${sum.value}`);
  parts.push("cu=INR");
  if (memo) parts.push(`tn=${encodeURIComponent(memo)}`);
  const check = "Before you share or print it, scan it with your own UPI app, check that it shows the right name and UPI ID, then go back without paying.";
  const over = Number(sum.value) > UPI_LIMIT ? `Most people can send at most ₹1,00,000 in one UPI payment, so ₹${rupees(sum.value)} may not go through. ` : "";
  return {
    text: `upi://pay?${parts.join("&")}`,
    note: over + check,
    hint: sum.value ? `The amount is fixed at ₹${rupees(sum.value)}, so the payer can't change it.` : "No amount is set, so the payer types it in.",
  };
}

function rupees(value) {
  const [rawWhole, rawPaise = ""] = value.split(".");
  const whole = rawWhole.replace(/^0+(?=\d)/, "");
  const paise = rawPaise.padEnd(2, "0");
  const grouped = whole.length > 3 ? whole.slice(0, -3).replace(/\B(?=(\d{2})+$)/g, ",") + "," + whole.slice(-3) : whole;
  return paise === "00" ? grouped : `${grouped}.${paise}`;
}

export function fileStem(kind, text) {
  const site = kind === "link" ? parseUrl(text)?.hostname.replace(/^www\./, "") : "";
  const stem = site || kind;
  return stem.replace(/[^a-z0-9.-]+/gi, "-").slice(0, 60);
}

export const showHidden = (text) => text.replace(HIDDEN, (c) => `[U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}]`);

function describeLink(url) {
  const flags = [];
  if (url.username || url.password) flags.push(`Everything before the @ is there to look like another site. This link goes to ${url.hostname}.`);
  if (/(^|\.)xn--/.test(url.hostname)) flags.push("The site name has letters from another alphabet, which can look the same as a site you know. The Site line shows its plain form.");
  if (/^[\d.]+$|^\[/.test(url.hostname)) flags.push("This link goes to a bare number address instead of a named site.");
  if (SHORT_LINKS.test(url.hostname.replace(/^www\./, ""))) flags.push("This is a short link, so the page it ends up on isn't shown here.");
  if (url.protocol === "http:") flags.push("This link isn't encrypted (http, not https).");
  return { label: "Link", rows: [["Site", url.host]], flags, href: url.href };
}

function wifiFields(text) {
  const fields = {};
  for (const m of text.slice(5).matchAll(/([A-Z0-9]+):((?:\\.|[^\\;])*);/gi)) fields[m[1].toUpperCase()] ??= m[2].replace(/\\(.)/g, "$1");
  return fields;
}

function describeWifi(text) {
  const { S = "", P = "", T = "", H = "" } = wifiFields(text);
  const open = !T || T.toLowerCase() === "nopass";
  const rows = [["Network", S]];
  if (P) rows.push(["Password", P]);
  rows.push(["Security", open ? "No password" : T]);
  if (/^true$/i.test(H)) rows.push(["Hidden", "Yes"]);
  return { label: "Wi-Fi network", rows, flags: [], password: P };
}

function describeUpi(text) {
  const start = text.indexOf("?");
  const end = start < 0 ? -1 : text.indexOf("#", start + 1);
  const query = new URLSearchParams(start < 0 ? "" : text.slice(start + 1, end < 0 ? undefined : end));
  const am = query.get("am");
  const cu = (query.get("cu") || "INR").trim().toUpperCase();
  const amount = am && (/^\d{1,15}(\.\d{1,2})?$/.test(am) ? (cu === "INR" ? `₹${rupees(am)}` : `${cu} ${am}`) : am);
  const rows = [["Pays to", query.get("pa")], ["Name given", query.get("pn")], ["Amount", amount], ["Note", query.get("tn")]];
  return {
    label: "UPI payment",
    rows: rows.filter(([, value]) => value),
    flags: ["This code is for sending money. You never need to scan a code to receive it, and the name is whatever the code's maker typed."],
  };
}

const SIMPLE = [
  [/^mailto:|^MATMSG:/i, "Email"],
  [/^tel:/i, "Phone number"],
  [/^smsto?:/i, "Text message"],
  [/^geo:/i, "Location"],
  [/^BEGIN:VCARD|^MECARD:/i, "Contact"],
  [/^BEGIN:VEVENT|^BEGIN:VCALENDAR/i, "Calendar event"],
];

export function describe(text) {
  const trimmed = text.trim();
  const url = /^https?:\/\//i.test(trimmed) && parseUrl(trimmed);
  if (url) return describeLink(url);
  if (/^WIFI:/i.test(trimmed)) return describeWifi(trimmed);
  if (/^upi:/i.test(trimmed)) return describeUpi(trimmed);
  if (/^otpauth(-migration)?:/i.test(trimmed)) {
    return { label: "Sign-in code setup", rows: [], flags: ["Anyone with this text can make your sign-in codes. Don't share it."] };
  }
  const known = SIMPLE.find(([pattern]) => pattern.test(trimmed));
  return { label: known ? known[1] : "Text", rows: [], flags: [] };
}
