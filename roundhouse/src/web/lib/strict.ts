// Zod speeds itself up by making functions from text, which our content security policy forbids. This must run
// before any schema is made, so main.tsx imports it first.
import { z } from "zod";

z.config({ jitless: true });
