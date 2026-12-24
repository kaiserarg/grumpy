import { Hono } from "hono";
import type { AppEnv } from "./http";

/** The address agents connect to, over the Model Context Protocol. */
export const mcp = new Hono<AppEnv>();
