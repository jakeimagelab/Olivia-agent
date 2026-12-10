"use client";

import { useSyncExternalStore } from "react";
import { readHermesState, subscribeHermesState } from "./statusPanelClient";

const initial = () => "checking" as const;

export function useHermesState() {
  return useSyncExternalStore(subscribeHermesState, readHermesState, initial);
}
