"use client";

import { useEffect, useState } from "react";
import { bridgeLocalFolderEntry, type BridgeFolderTreeEntry } from "@/lib/photo-bridge/folderTree";
import { queryBridgeFolderTrailPermission, readBridgeFolderFavorites, readBridgeRecentFolders, saveBridgeFolderFavorites } from "@/lib/photo-bridge/recentFolder";

function favoriteKey(entry: BridgeFolderTreeEntry) {
  return entry.kind === "local" ? `local:${entry.path.normalize("NFC")}` : `nas:${entry.selection.rootName}:${entry.path}`;
}

export function useOliviaBridgeNavigator(root: BridgeFolderTreeEntry | null) {
  const [favorites, setFavorites] = useState<BridgeFolderTreeEntry[]>([]);
  const [locations, setLocations] = useState<{ entry: BridgeFolderTreeEntry; disconnected: boolean }[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    void readBridgeFolderFavorites()
      .then((items) => { if (current) setFavorites(items); })
      .catch(() => { if (current) setError("즐겨찾기를 읽지 못했습니다."); });
    return () => { current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    void readBridgeRecentFolders().then(async (items) => {
      const roots = new Map<string, BridgeFolderTreeEntry>();
      if (root) roots.set(favoriteKey(root), root);
      for (const item of items) {
        const entry = bridgeLocalFolderEntry(item.trail.slice(0, 1));
        if (entry && !roots.has(favoriteKey(entry))) roots.set(favoriteKey(entry), entry);
      }
      const known = await Promise.all([...roots.values()].map(async (entry) => ({
        entry,
        disconnected: entry.kind === "local" && await queryBridgeFolderTrailPermission(entry.trail, "read").catch(() => "denied") === "denied",
      })));
      if (current) setLocations(known);
    }).catch(() => { if (current) setLocations(root ? [{ entry: root, disconnected: false }] : []); });
    return () => { current = false; };
  }, [root]);

  const isFavorite = (entry: BridgeFolderTreeEntry) => favorites.some((item) => favoriteKey(item) === favoriteKey(entry));
  const toggleFavorite = (entry: BridgeFolderTreeEntry) => {
    const next = isFavorite(entry) ? favorites.filter((item) => favoriteKey(item) !== favoriteKey(entry)) : [...favorites, entry];
    setFavorites(next);
    setError("");
    void saveBridgeFolderFavorites(next).catch(() => setError("즐겨찾기를 저장하지 못했습니다."));
  };
  return { favorites, locations, isFavorite, toggleFavorite, error };
}
