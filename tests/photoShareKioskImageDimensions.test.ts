import sharp from "sharp";
import type { SupabaseClient } from "@supabase/supabase-js";
import { expect, it, vi } from "vitest";
import { storeKioskPhoto } from "@/lib/photo-share/kiosk/images";

it.each([[1, 400, 600], [6, 600, 400]])(
  "stores orientation-aware dimensions for kiosk layout (orientation %s)",
  async (orientation, width, height) => {
    const jpeg = await sharp({
      create: { width: 400, height: 600, channels: 3, background: "#eeeeee" },
    }).withMetadata({ orientation }).jpeg().toBuffer();
    const upload = vi.fn().mockResolvedValue({ error: null });
    const db = { storage: { from: () => ({ upload }) } } as unknown as SupabaseClient;
    const file = new File([new Uint8Array(jpeg)], "fixture.jpg");
    expect(await storeKioskPhoto(db, "project", "asset", file)).toEqual({ width, height });
    expect(upload).toHaveBeenCalledTimes(2);
  },
);
