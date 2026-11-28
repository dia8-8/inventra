import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import api from "../api/client";
import { PageSkeleton } from "../components/ui";
import AddressAutocomplete from "../components/AddressAutocomplete";
import TaxSettings from "../components/TaxSettings";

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
import { useNotify, errorMessage } from "../context/NotifyContext";
import { useAuth } from "../context/AuthContext";
import { parseVariableWeightCode } from "../lib/variableWeightBarcode";

export default function Settings() {
  const notify = useNotify();
  const { refresh, can } = useAuth();
  const [form, setForm] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.get("/settings").then(({ data }) => setForm(data));
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError("");
    setSaved(false);
    setSaving(true);
    try {
      const { data } = await api.patch("/settings", {
        companyName: form.companyName,
        address: form.address,
        phone: form.phone,
        email: form.email,
        invoicePrefix: form.invoicePrefix,
        currency: form.currency,
        defaultLowStockThreshold: form.defaultLowStockThreshold,
        timezone: form.timezone,
        variableWeightEnabled: form.variableWeightEnabled,
        variableWeightPrefix: form.variableWeightPrefix,
        variableWeightItemStart: form.variableWeightItemStart,
        variableWeightItemLength: form.variableWeightItemLength,
        variableWeightWeightStart: form.variableWeightWeightStart,
        variableWeightWeightLength: form.variableWeightWeightLength,
        variableWeightDecimals: form.variableWeightDecimals,
        variableWeightUnit: form.variableWeightUnit,
      });
      setForm(data);
      setSaved(true);
      notify.success("Settings saved");
      refresh().catch(() => {}); // pick up a renamed company in the navbar
    } catch (err) {
      setError(err.response?.data?.error || "Something went wrong");
    } finally {
      setSaving(false);
    }
  }

  if (!form) return <PageSkeleton rows={3} />;

  return (
    <div className="space-y-4 max-w-xl">
      <div>
        <h1 className="text-xl font-semibold dark:text-gray-100">Settings</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">Company info and invoicing defaults</p>
      </div>

      {can("invoices.design") && (
      <Link
        to="/settings/invoice"
        className="flex items-center justify-between gap-3 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl p-4 shadow-sm hover:border-brand-400 transition"
      >
        <div>
          <div className="text-sm font-semibold dark:text-gray-100">Invoice layout</div>
          <div className="text-xs text-gray-500 dark:text-gray-400">Design your invoice: drag sections into place, add a logo, pick colors</div>
        </div>
        <span className="text-brand-500 text-lg" aria-hidden="true">→</span>
      </Link>
      )}

      {can("settings.edit") && (
      <form onSubmit={handleSubmit} className="card p-4 space-y-3">
        {error && <div className="bg-red-50 dark:bg-red-900/30 text-red-700 dark:text-red-300 text-sm px-3 py-2 rounded-lg">{error}</div>}
        {saved && <div className="bg-green-50 dark:bg-green-900/30 text-green-700 dark:text-green-300 text-sm px-3 py-2 rounded-lg">Settings saved</div>}

        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Company name</label>
          <input
            required
            value={form.companyName}
            onChange={(e) => setForm({ ...form, companyName: e.target.value })}
            className="input w-full"
          />
        </div>
        <AddressAutocomplete label="Address" value={form.address || ""} onChange={(v) => setForm((prev) => ({ ...prev, address: v }))} />
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Phone</label>
            <input
              type="tel"
              value={form.phone || ""}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="input w-full"
              placeholder="514-555-0123"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Email</label>
            <input
              type="email"
              value={form.email || ""}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              className="input w-full"
              placeholder="billing@yourcompany.com"
            />
          </div>
        </div>
        <p className="-mt-1 text-xs text-gray-500 dark:text-gray-400">The address, phone and email appear on your invoices.</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Invoice prefix</label>
            <input
              required
              value={form.invoicePrefix}
              onChange={(e) => setForm({ ...form, invoicePrefix: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Currency</label>
            <input
              required
              value={form.currency}
              onChange={(e) => setForm({ ...form, currency: e.target.value })}
              className="input w-full"
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Default low stock threshold</label>
            <input
              type="number"
              min="0"
              step="0.01"
              required
              value={form.defaultLowStockThreshold}
              onChange={(e) => setForm({ ...form, defaultLowStockThreshold: e.target.value })}
              className="input w-full"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Time zone</label>
            <select value={form.timezone || "America/Toronto"} onChange={(e) => setForm({ ...form, timezone: e.target.value })} className="input w-full">
              {TIME_ZONES.map(([tz, label]) => (
                <option key={tz} value={tz}>
                  {label}
                </option>
              ))}
              {form.timezone && !TIME_ZONES.some(([tz]) => tz === form.timezone) && <option value={form.timezone}>{form.timezone}</option>}
            </select>
            <p className="mt-1 text-xs text-gray-400 dark:text-gray-500">Decides when a day starts for the calendar and fixed orders.</p>
          </div>
        </div>

        <div className="border-t border-gray-200 dark:border-gray-700 pt-4 space-y-3">
          <div className="flex items-start gap-2">
            <input
              type="checkbox"
              id="vwEnabled"
              checked={form.variableWeightEnabled}
              onChange={(e) => setForm({ ...form, variableWeightEnabled: e.target.checked })}
              className="mt-1 rounded border-gray-300 dark:border-gray-600"
            />
            <label htmlFor="vwEnabled" className="text-sm font-medium text-gray-700 dark:text-gray-300">
              Enable variable-weight barcodes (scale-printed meat/deli labels)
            </label>
          </div>
          <p className="text-xs text-gray-400 dark:text-gray-500">
            When scanning in the Scan page, if a code doesn't exactly match a product's saved barcode, we'll try reading it
            as &lt;prefix&gt;&lt;item code&gt;&lt;weight&gt; using the layout below, then look up just the item code against
            products' barcodes and use the decoded weight as the stock-in quantity.
          </p>

          {form.variableWeightEnabled && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Prefix (leading digit(s))</label>
                  <input
                    value={form.variableWeightPrefix}
                    onChange={(e) => setForm({ ...form, variableWeightPrefix: e.target.value })}
                    className="input w-full font-mono"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Weight unit</label>
                  <select
                    value={form.variableWeightUnit}
                    onChange={(e) => setForm({ ...form, variableWeightUnit: e.target.value })}
                    className="input w-full"
                  >
                    <option value="kg">kg</option>
                    <option value="lb">lb</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Item code start (0-based)</label>
                  <input
                    type="number"
                    min="0"
                    value={form.variableWeightItemStart}
                    onChange={(e) => setForm({ ...form, variableWeightItemStart: e.target.value })}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Item code length</label>
                  <input
                    type="number"
                    min="1"
                    value={form.variableWeightItemLength}
                    onChange={(e) => setForm({ ...form, variableWeightItemLength: e.target.value })}
                    className="input w-full"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Weight start (0-based)</label>
                  <input
                    type="number"
                    min="0"
                    value={form.variableWeightWeightStart}
                    onChange={(e) => setForm({ ...form, variableWeightWeightStart: e.target.value })}
                    className="input w-full"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Weight length</label>
                  <input
                    type="number"
                    min="1"
                    value={form.variableWeightWeightLength}
                    onChange={(e) => setForm({ ...form, variableWeightWeightLength: e.target.value })}
                    className="input w-full"
                  />
                </div>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Decimal places in weight</label>
                <input
                  type="number"
                  min="0"
                  max="6"
                  value={form.variableWeightDecimals}
                  onChange={(e) => setForm({ ...form, variableWeightDecimals: e.target.value })}
                  className="input w-full"
                />
                <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                  E.g. weight digits "00850" with 3 decimal places → {(850 / 1000).toFixed(3)} {form.variableWeightUnit}.
                </p>
              </div>

              <VariableWeightTester settings={form} />
            </>
          )}
        </div>

        <button
          type="submit"
          disabled={saving}
          className="btn-primary w-full"
        >
          {saving ? "Saving…" : "Save Settings"}
        </button>
      </form>
      )}

      {can("settings.edit") && <TaxSettings />}
    </div>
  );
}

function VariableWeightTester({ settings }) {
  const [testCode, setTestCode] = useState("");
  const trimmed = testCode.trim();
  const parsed = trimmed ? parseVariableWeightCode(trimmed, settings) : null;

  return (
    <div className="bg-gray-50 dark:bg-gray-900/60 rounded-lg p-3 space-y-2">
      <label className="block text-xs font-medium text-gray-600 dark:text-gray-300">Test with a sample code (not saved)</label>
      <input
        value={testCode}
        onChange={(e) => setTestCode(e.target.value)}
        placeholder="e.g. 2123450085003"
        className="input w-full font-mono"
      />
      {trimmed &&
        (parsed ? (
          <div className="text-xs text-green-700 dark:text-green-400">
            Item code: <span className="font-mono font-semibold">{parsed.itemCode}</span> · Weight:{" "}
            <span className="font-semibold">
              {parsed.weight} {settings.variableWeightUnit}
            </span>
          </div>
        ) : (
          <div className="text-xs text-red-600 dark:text-red-400">
            Doesn't match this layout — check the prefix, or the code may be too short for these positions.
          </div>
        ))}
    </div>
  );
}
