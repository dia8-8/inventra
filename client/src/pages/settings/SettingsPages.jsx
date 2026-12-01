import { useState } from "react";
import { Link } from "react-router-dom";
import AddressAutocomplete from "../../components/AddressAutocomplete";
import TaxSettings from "../../components/TaxSettings";
import CategoryManager from "../../components/CategoryManager";
import StorageManager from "../../components/StorageManager";
import { useAuth } from "../../context/AuthContext";
import { useNotify, errorMessage } from "../../context/NotifyContext";
import { useCategories } from "../../lib/categories";
import { useStorageAreas } from "../../lib/storageAreas";
import { SettingsCard, fieldLabel, useSettingsPage } from "./SettingsLayout";

const TIME_ZONES = [
  ["America/Toronto", "Eastern (Montreal, Toronto)"],
  ["America/Halifax", "Atlantic (Halifax)"],
  ["America/St_Johns", "Newfoundland"],
  ["America/Winnipeg", "Central (Winnipeg)"],
  ["America/Regina", "Saskatchewan"],
  ["America/Edmonton", "Mountain (Edmonton, Calgary)"],
  ["America/Vancouver", "Pacific (Vancouver)"],
  ["America/New_York", "US Eastern (New York)"],
  ["America/Chicago", "US Central (Chicago)"],
  ["America/Denver", "US Mountain (Denver)"],
  ["America/Los_Angeles", "US Pacific (Los Angeles)"],
  ["Europe/Paris", "Central Europe (Paris)"],
  ["Europe/London", "United Kingdom (London)"],
  ["UTC", "UTC"],
];
const CURRENCIES = [
  ["CAD", "Canadian dollar (CAD)"],
  ["USD", "US dollar (USD)"],
  ["EUR", "Euro (EUR)"],
  ["GBP", "British pound (GBP)"],
  ["MXN", "Mexican peso (MXN)"],
];

// form state for a few fields of the settings, and saving just those
function usePart(keys) {
  const { settings, save } = useSettingsPage();
  const notify = useNotify();
  const [form, setForm] = useState(() => Object.fromEntries(keys.map((k) => [k, settings[k] ?? ""])));
  const [saving, setSaving] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await save(form);
      setForm(Object.fromEntries(keys.map((k) => [k, saved[k] ?? ""])));
    } catch (err) {
      notify.error(errorMessage(err, "Couldn't save the settings"));
    } finally {
      setSaving(false);
    }
  }
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  return { form, set, submit, saving };
}

export function CompanySettings() {
  const { form, set, submit, saving } = usePart(["companyName", "address", "phone", "email"]);
  return (
    <SettingsCard title="Company" description="Shown on your invoices and in the app. The address is also where delivery routes start." onSubmit={submit} saving={saving}>
      <div>
        <label className={fieldLabel}>Company name</label>
        <input required value={form.companyName} onChange={(e) => set({ companyName: e.target.value })} className="input w-full" />
      </div>
      <AddressAutocomplete label="Address" value={form.address || ""} onChange={(v) => set({ address: v })} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={fieldLabel}>Phone</label>
          <input type="tel" value={form.phone || ""} onChange={(e) => set({ phone: e.target.value })} placeholder="514-555-0123" className="input w-full" />
        </div>
        <div>
          <label className={fieldLabel}>Email</label>
          <input type="email" value={form.email || ""} onChange={(e) => set({ email: e.target.value })} placeholder="billing@yourcompany.com" className="input w-full" />
        </div>
      </div>
    </SettingsCard>
  );
}

export function RegionalSettings() {
  const { form, set, submit, saving } = usePart(["timezone", "currency"]);
  return (
    <SettingsCard title="Region & currency" onSubmit={submit} saving={saving}>
      <div>
        <label className={fieldLabel}>Time zone</label>
        <select value={form.timezone || "America/Toronto"} onChange={(e) => set({ timezone: e.target.value })} className="input w-full">
          {TIME_ZONES.map(([tz, label]) => (
            <option key={tz} value={tz}>
              {label}
            </option>
          ))}
          {form.timezone && !TIME_ZONES.some(([tz]) => tz === form.timezone) && <option value={form.timezone}>{form.timezone}</option>}
        </select>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Decides when a day starts for the calendar, fixed orders and delivery tracking.</p>
      </div>
      <div>
        <label className={fieldLabel}>Currency</label>
        <select value={form.currency} onChange={(e) => set({ currency: e.target.value })} className="input w-full">
          {CURRENCIES.map(([code, label]) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
          {form.currency && !CURRENCIES.some(([c]) => c === form.currency) && <option value={form.currency}>{form.currency}</option>}
        </select>
        <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">Used on invoices.</p>
      </div>
    </SettingsCard>
  );
}

export function InvoiceSettings() {
  const { can } = useAuth();
  const { form, set, submit, saving } = usePart(["invoicePrefix"]);
  return (
    <div className="space-y-4">
      {can("settings.edit") && (
        <SettingsCard title="Numbering" description="Orders and invoices are numbered PREFIX-0001, PREFIX-0002 …" onSubmit={submit} saving={saving}>
          <div className="max-w-xs">
            <label className={fieldLabel}>Invoice prefix</label>
            <input required maxLength={10} value={form.invoicePrefix} onChange={(e) => set({ invoicePrefix: e.target.value })} className="input w-full" />
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Next invoices look like <span className="font-mono">{form.invoicePrefix || "ORD"}-0042</span>
            </p>
          </div>
        </SettingsCard>
      )}
      {can("invoices.design") && (
        <Link to="/settings/invoice" className="card p-4 flex items-center justify-between gap-3 hover:border-brand-400 transition">
          <div>
            <div className="text-sm font-semibold dark:text-gray-100">Invoice design</div>
            <div className="text-xs text-gray-500 dark:text-gray-400">Drag sections into place, add your logo, pick colors and columns</div>
          </div>
          <span className="text-brand-500 text-lg" aria-hidden="true">
            →
          </span>
        </Link>
      )}
    </div>
  );
}

export function InventorySettings() {
  const { form, set, submit, saving } = usePart(["defaultLowStockThreshold"]);
  const categories = useCategories();
  const areas = useStorageAreas();
  const [open, setOpen] = useState(null);
  return (
    <div className="space-y-4">
      <SettingsCard title="Low stock" description="New products warn when their stock falls to this level. Each product can have its own level too." onSubmit={submit} saving={saving}>
        <div className="max-w-xs">
          <label className={fieldLabel}>Default low stock level</label>
          <input type="number" min="0" step="0.01" required value={form.defaultLowStockThreshold} onChange={(e) => set({ defaultLowStockThreshold: e.target.value })} className="input w-full" />
        </div>
      </SettingsCard>
      <div className="card p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold dark:text-gray-100">Product categories</div>
          <div className="text-xs text-gray-500 dark:text-gray-400">{categories.length ? categories.map((c) => c.name).join(", ") : "None yet"}</div>
        </div>
        <button type="button" onClick={() => setOpen("categories")} className="btn-secondary btn-sm">
          Manage
        </button>
      </div>
      <div className="card p-4 flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-sm font-semibold dark:text-gray-100">Storage areas</div>
          <div className="text-xs text-gray-500 dark:text-gray-400">{areas.length ? areas.map((a) => a.name).join(", ") : "Fridge, freezer, dry storage … none yet"}</div>
        </div>
        <button type="button" onClick={() => setOpen("storage")} className="btn-secondary btn-sm">
          Manage
        </button>
      </div>
      <div className="card p-4">
        <div className="text-sm font-semibold dark:text-gray-100">Scale labels</div>
        <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
          Labels that hold an item code and a weight (from a meat or deli scale) are set up on each product, because every scale and supplier prints them differently. Open a product and use “Scale label”.
        </p>
      </div>
      {open === "categories" && <CategoryManager onClose={() => setOpen(null)} />}
      {open === "storage" && <StorageManager onClose={() => setOpen(null)} />}
    </div>
  );
}

export function TaxesSettings() {
  return <TaxSettings />;
}
