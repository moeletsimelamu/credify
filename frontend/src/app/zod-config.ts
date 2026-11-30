/**
 * Zod normally probes `new Function` to speed up validation. The SPA's Content-Security-Policy
 * forbids eval, and browsers report the probe as a violation even though Zod catches it, so
 * the compiled fast path is switched off (SECURITY.md §4). Imported first by main.tsx.
 */
import { z } from "zod";

z.config({ jitless: true });
