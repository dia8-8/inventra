import { useEffect, useState } from "react";
import api from "../api/client";

// The company's storage areas (fridge, freezer ...), loaded once and shared by every page.
let cache = null;
let pending = null;
const listeners = new Set();

// Another account signs in: forget the old company's list
export function forgetStorageAreas() {
  cache = null;
  pending = null;
  listeners.forEach((fn) => fn([]));
}

export function reloadStorageAreas() {
  pending = api
    .get("/storage-areas")
    .then(({ data }) => {
      cache = data;
      listeners.forEach((fn) => fn(data));
      return data;
    })
    .catch(() => cache || [])
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function useStorageAreas() {
  const [list, setList] = useState(cache || []);
  useEffect(() => {
    listeners.add(setList);
    if (!cache && !pending) reloadStorageAreas();
    return () => listeners.delete(setList);
  }, []);
  return list;
}

// What each kind looks like. Class names written out in full for Tailwind.
export const STORAGE_KINDS = {
  FREEZER: { label: "Freezer", chip: "bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200", bar: "bg-sky-500", temp: "-18 °C" },
  FRIDGE: { label: "Fridge / cooler", chip: "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-200", bar: "bg-teal-500", temp: "0-4 °C" },
  DRY: { label: "Dry storage", chip: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200", bar: "bg-amber-500", temp: "" },
  OTHER: { label: "Other", chip: "bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200", bar: "bg-gray-400", temp: "" },
};
export const kindOf = (area) => STORAGE_KINDS[area?.kind] || STORAGE_KINDS.OTHER;

export const STARTER_AREAS = [
  { name: "Fridge", kind: "FRIDGE", temperature: "0-4 °C" },
  { name: "Freezer", kind: "FREEZER", temperature: "-18 °C" },
  { name: "Dry storage", kind: "DRY", temperature: null },
];

export function StorageIcon({ kind, className = "h-4 w-4" }) {
  const common = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", className, "aria-hidden": true };
  if (kind === "FREEZER")
    return (
      <svg {...common}>
        <path d="M12 2v20M4.5 6.5l15 11M19.5 6.5l-15 11" />
        <path d="M9.5 3.5 12 6l2.5-2.5M9.5 20.5 12 18l2.5 2.5" />
      </svg>
    );
  if (kind === "FRIDGE")
    return (
      <svg {...common}>
        <rect x="6" y="2.5" width="12" height="19" rx="2" />
        <path d="M6 10h12M9 6v2M9 13v3" />
      </svg>
    );
  if (kind === "DRY")
    return (
      <svg {...common}>
        <path d="M3.5 8 12 3.5 20.5 8v8L12 20.5 3.5 16z" />
        <path d="M3.5 8 12 12.5 20.5 8M12 12.5v8" />
      </svg>
    );
  return (
    <svg {...common}>
      <path d="M4 5h16M4 12h16M4 19h16" />
      <path d="M6 5v14M18 5v14" />
    </svg>
  );
}
