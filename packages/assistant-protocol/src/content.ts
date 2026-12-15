import { z } from "zod";

const SkillInfoSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  version: z.string().optional(),
  url: z.string().optional(),
});

export const GetSkillsResponseSchema = z.object({
  skills: z.array(SkillInfoSchema),
});

export type SkillInfo = z.infer<typeof SkillInfoSchema>;
