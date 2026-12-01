import { useEffect, useState } from "react";
import { NavLink, Navigate, Outlet, useLocation, useOutletContext } from "react-router-dom";
import api from "../../api/client";
import { PageSkeleton } from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { useNotify } from "../../context/NotifyContext";

// Settings, split into pages. Each page edits its own part and saves only that.
export const SETTINGS_PAGES = [
  { to: "company", label: "Company", hint: "Name, address and contact details", perm: "settings.edit" },
  { to: "regional", label: "Region & currency", hint: "Time zone and currency", perm: "settings.edit" },
  { to: "invoices", label: "Invoices", hint: "Numbering and the invoice design", anyPerm: ["settings.edit", "invoices.design"] },
  { to: "inventory", label: "Inventory", hint: "Low stock, categories, storage areas", perm: "settings.edit" },
  { to: "taxes", label: "Taxes", hint: "The taxes added to your sales", perm: "settings.edit" },
];

export function useSettingsPage() {
  return useOutletContext();
}

export default function SettingsLayout() {
  const { can, refresh } = useAuth();
  const notify = useNotify();
  const location = useLocation();
  const [settings, setSettings] = useState(null);
  const pages = SETTINGS_PAGES.filter((p) => (p.perm ? can(p.perm) : p.anyPerm.some((k) => can(k))));

  useEffect(() => {
    api.get("/settings").then(({ data }) => setSettings(data));
  }, []);

  // save part of the settings; throws so the page can show the error
  async function save(fields, message = "Settings saved") {
    const { data } = await api.patch("/settings", fields);
    setSettings(data);
    notify.success(message);
    if ("companyName" in fields) refresh().catch(() => {}); // the navbar shows the company name
    return data;
  }

  if (/^\/settings\/?$/.test(location.pathname)) return pages.length ? <Navigate to={`/settings/${pages[0].to}`} replace /> : null;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold dark:text-gray-100">Settings</h1>
        <p className="text-sm text-gray-500 dark:text-gray-400">How your company and the app are set up</p>
      </div>
      <div className="grid gap-5 md:grid-cols-[220px_minmax(0,1fr)] items-start">
        <nav aria-label="Settings sections" className="flex md:flex-col gap-1 overflow-x-auto pb-1 md:pb-0 md:sticky md:top-20">
          {pages.map((p) => (
            <NavLink
              key={p.to}
              to={`/settings/${p.to}`}
              className={({ isActive }) =>
                `shrink-0 rounded-xl px-3 py-2 text-sm transition ${isActive ? "bg-brand-50 text-brand-700 dark:bg-brand-900/30 dark:text-brand-200 font-semibold" : "text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800"}`
              }
            >
              <span className="block">{p.label}</span>
              <span className="hidden md:block text-[11px] font-normal text-gray-400 dark:text-gray-500">{p.hint}</span>
            </NavLink>
          ))}
        </nav>
        <div className="min-w-0 max-w-2xl">{settings ? <Outlet context={{ settings, save }} /> : <PageSkeleton rows={3} />}</div>
      </div>
    </div>
  );
}

// A card with a title, its fields and a save button
export function SettingsCard({ title, description, onSubmit, saving, children, footer }) {
  return (
    <form onSubmit={onSubmit} className="card p-4 space-y-3">
      <div>
        <h2 className="text-sm font-semibold dark:text-gray-100">{title}</h2>
        {description && <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{description}</p>}
      </div>
      {children}
      {onSubmit && (
        <div className="flex justify-end pt-1">
          <button type="submit" disabled={saving} className="btn-primary">
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      )}
      {footer}
    </form>
  );
}

export const fieldLabel = "block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1";
