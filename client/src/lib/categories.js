import { useEffect, useState } from "react";
import api from "../api/client";
import { setCategoryColors } from "./categoryColor";

// The company's category list, loaded once and shared by every page that needs it.
let cache = null; // the loaded list
let pending = null;
const listeners = new Set();

function publish(list) {
  cache = list;
  setCategoryColors(list);
  listeners.forEach((fn) => fn(list));
}

export function reloadCategories() {
  pending = api
    .get("/categories")
    .then(({ data }) => {
      publish(data);
      return data;
    })
    .catch(() => cache || [])
    .finally(() => {
      pending = null;
    });
  return pending;
}

export function useCategories() {
  const [list, setList] = useState(cache || []);
  useEffect(() => {
    listeners.add(setList);
    if (!cache && !pending) reloadCategories();
    return () => listeners.delete(setList);
  }, []);
  return list;
}
