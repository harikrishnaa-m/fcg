import { RequestParamHandler } from "express";
import { z } from "zod";

const uuid = z.string().uuid();

export const uuidParam: RequestParamHandler = (_req, res, next, value) => {
  if (!uuid.safeParse(value).success)
    return res.status(400).json({ message: "Invalid id" });
  next();
};
