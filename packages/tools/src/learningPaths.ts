import { z } from "zod";

// The private catalogue is the only copy of the learning paths Matheus
// authored at CodeSignal. This module is the contract for that JSON; the
// corpus builder turns each path into a searchable document. No tool reads it
// directly.
const courseSchema = z.object({
  title: z.string().min(1),
  prodLink: z.string().url(),
  summary: z.string().min(1),
  whatWasBuilt: z.string().min(1),
  practiceTypes: z.array(z.string()),
  tools: z.array(z.string()),
});

const pathSchema = z.object({
  title: z.string().min(1),
  prodLink: z.string().url(),
  level: z.string().min(1),
  targetJob: z.string().min(1),
  summary: z.string().min(1),
  whatWasBuilt: z.string().min(1),
  topics: z.array(z.string()),
  tools: z.array(z.string()),
  courses: z.array(courseSchema),
});

export type LearningPathCourse = {
  title: string;
  url: string;
  summary: string;
  whatWasBuilt: string;
  practiceTypes: string[];
  tools: string[];
};

export type LearningPath = {
  // Stable slug from the public URL, e.g. "fastapi-essentials-for-python-developers".
  id: string;
  title: string;
  url: string;
  level: string;
  targetJob: string;
  // From the "DEPRECATED " title prefix in the export. Deprecated paths stay
  // searchable but are marked so they are not presented as current work.
  status: "live" | "deprecated";
  summary: string;
  whatWasBuilt: string;
  topics: string[];
  tools: string[];
  courses: LearningPathCourse[];
};

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function parseLearningPaths(raw: string): LearningPath[] {
  return (
    z.array(pathSchema).parse(JSON.parse(raw)) as z.infer<typeof pathSchema>[]
  ).map((path) => {
    const deprecated = /^deprecated\s+/i.test(path.title);
    const title = path.title.replace(/^deprecated\s+/i, "").trim();
    const id =
      slugify(path.prodLink.split("/").filter(Boolean).at(-1) ?? "") ||
      slugify(title);

    return {
      id,
      title,
      url: path.prodLink,
      level: path.level,
      targetJob: path.targetJob,
      status: deprecated ? ("deprecated" as const) : ("live" as const),
      summary: path.summary,
      whatWasBuilt: path.whatWasBuilt,
      topics: path.topics,
      tools: path.tools,
      courses: path.courses.map((course) => ({
        title: course.title,
        url: course.prodLink,
        summary: course.summary,
        whatWasBuilt: course.whatWasBuilt,
        practiceTypes: course.practiceTypes,
        tools: course.tools,
      })),
    };
  });
}
