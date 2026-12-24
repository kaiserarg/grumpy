import { Hono } from "hono";
import type { AppEnv } from "../../http";

/** Phones and browsers that can approve. */
export const devices = new Hono<AppEnv>();
