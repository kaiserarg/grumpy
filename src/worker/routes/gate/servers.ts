import { Hono } from "hono";
import type { AppEnv } from "../../http";

/** Servers and their enrollment. */
export const servers = new Hono<AppEnv>();
