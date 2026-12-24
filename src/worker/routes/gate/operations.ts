import { Hono } from "hono";
import type { AppEnv } from "../../http";

/** What agents asked for. */
export const operations = new Hono<AppEnv>();
