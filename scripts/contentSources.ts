import {
  parseLearningPaths,
  parsePortfolioArtifact,
  slugify,
  type ContentArtifact,
  type ContentDocument,
  type ContentSection,
  type LearningPath,
  type PortfolioProject,
} from "@portfolio/tools";

function unique(values: Array<string | undefined>): string[] {
  return [
    ...new Set(
      values
        .map((value) => value?.trim())
        .filter((value): value is string => Boolean(value)),
    ),
  ];
}

function uniqueSectionId(
  id: string,
  used: Set<string>,
): string {
  const base = id || "section";
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

export function learningPathDocuments(paths: LearningPath[]): ContentDocument[] {
  return paths.map((path) => {
    const used = new Set<string>();
    const sections: ContentSection[] = [
      {
        id: uniqueSectionId("overview", used),
        heading: "Overview",
        text: path.summary,
      },
      {
        id: uniqueSectionId("what-learners-build", used),
        heading: "What learners build",
        text: path.whatWasBuilt,
      },
      {
        id: uniqueSectionId("path-details", used),
        heading: "Path details",
        text: [
          `Level: ${path.level}`,
          `Target job: ${path.targetJob}`,
          path.topics.length > 0 ? `Topics: ${path.topics.join(", ")}` : "",
          path.tools.length > 0 ? `Tools: ${path.tools.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      },
      ...path.courses.map((course) => ({
        id: uniqueSectionId(`course-${slugify(course.title)}`, used),
        heading: `Course: ${course.title}`,
        text: [
          course.summary,
          `What learners build: ${course.whatWasBuilt}`,
          course.practiceTypes.length > 0
            ? `Practice: ${course.practiceTypes.join(", ")}`
            : "",
          course.tools.length > 0 ? `Tools: ${course.tools.join(", ")}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      })),
    ];

    return {
      id: `learning-paths/${path.id}`,
      collection: "learning-paths",
      title: path.title,
      summary: path.summary,
      tags: unique([
        path.level,
        path.targetJob,
        ...path.topics,
        ...path.tools,
        ...path.courses.flatMap((course) => course.tools),
      ]),
      aliases: [],
      url: path.url,
      status: path.status === "deprecated" ? "deprecated" : "active",
      sections,
    };
  });
}

export function projectDocuments(projects: PortfolioProject[]): ContentDocument[] {
  return projects.map((project) => {
    const url = project.links.demo ?? project.links.repo;
    return {
      id: `projects/${project.id}`,
      collection: "projects",
      title: project.name,
      summary: project.summary,
      tags: unique([...project.stack, ...(project.concepts ?? [])]),
      aliases: [],
      ...(url ? { url } : {}),
      links: project.links,
      status: "active" as const,
      sections: [
        {
          id: "overview",
          heading: "Overview",
          text: project.summary,
        },
        ...(project.role
          ? [{ id: "role", heading: "Role", text: project.role }]
          : []),
        ...(project.highlights.length > 0
          ? [
              {
                id: "highlights",
                heading: "Highlights",
                text: project.highlights.map((highlight) => `- ${highlight}`).join("\n"),
              },
            ]
          : []),
      ],
    };
  });
}

type FrontMatter = {
  id?: string;
  title: string;
  collection: string;
  summary?: string;
  tags: string[];
  aliases: string[];
  url?: string;
  status?: "active" | "deprecated";
};

function scalar(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "");
}

function list(value: string): string[] {
  const trimmed = value.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed
      .slice(1, -1)
      .split(",")
      .map(scalar)
      .filter(Boolean);
  }
  return trimmed ? [scalar(trimmed)] : [];
}

function parseFrontMatter(raw: string, path: string): {
  front: FrontMatter;
  body: string;
} {
  const normalized = raw.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`${path}: expected YAML front matter starting with "---"`);
  }

  const end = normalized.indexOf("\n---", 4);
  if (end < 0) {
    throw new Error(`${path}: front matter is not closed with "---"`);
  }

  const header = normalized.slice(4, end);
  const body = normalized.slice(end + 4).replace(/^\n/, "");
  const values = new Map<string, string>();

  for (const line of header.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) {
      continue;
    }
    const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(line);
    if (!match) {
      throw new Error(`${path}: unsupported front-matter line "${line}"`);
    }
    values.set(match[1]!.toLowerCase(), match[2]!);
  }

  const title = values.get("title");
  const collection = values.get("collection");
  if (!title || !collection) {
    throw new Error(`${path}: front matter requires "title" and "collection"`);
  }

  const status = values.get("status");
  if (status && status !== "active" && status !== "deprecated") {
    throw new Error(`${path}: status must be "active" or "deprecated"`);
  }

  return {
    front: {
      ...(values.get("id") ? { id: scalar(values.get("id")!) } : {}),
      title: scalar(title),
      collection: scalar(collection),
      ...(values.get("summary") ? { summary: scalar(values.get("summary")!) } : {}),
      tags: list(values.get("tags") ?? ""),
      aliases: list(values.get("aliases") ?? ""),
      ...(values.get("url") ? { url: scalar(values.get("url")!) } : {}),
      ...(status ? { status: status as "active" | "deprecated" } : {}),
    },
    body,
  };
}

function sectionsFromBody(body: string, path: string): ContentSection[] {
  const rawSections: Array<{ heading: string; lines: string[] }> = [];
  let current = { heading: "Overview", lines: [] as string[] };

  for (const line of body.split("\n")) {
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (match) {
      rawSections.push(current);
      current = { heading: match[1]!, lines: [] };
    } else {
      current.lines.push(line);
    }
  }
  rawSections.push(current);

  const used = new Set<string>();
  const sections = rawSections
    .map(({ heading, lines }) => ({
      heading,
      text: lines.join("\n").trim(),
    }))
    .filter(({ text }) => text.length > 0)
    .map(({ heading, text }) => ({
      id: uniqueSectionId(slugify(heading), used),
      heading,
      text,
    }));

  if (sections.length === 0) {
    throw new Error(`${path}: document has no content sections`);
  }

  return sections;
}

function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) {
    return flat;
  }
  const cut = flat.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > max / 2 ? lastSpace : max).trimEnd()}…`;
}

export function markdownDocuments(
  files: Array<{ path: string; raw: string }>,
): ContentDocument[] {
  return files.map(({ path, raw }) => {
    const { front, body } = parseFrontMatter(raw, path);
    const sections = sectionsFromBody(body, path);
    const id = front.id?.includes("/")
      ? front.id
      : `${front.collection}/${front.id ?? slugify(path.replace(/^.*\//, "").replace(/\.md$/i, ""))}`;

    return {
      id,
      collection: front.collection,
      title: front.title,
      summary: front.summary ?? truncate(sections[0]!.text, 200),
      tags: front.tags,
      aliases: front.aliases,
      ...(front.url ? { url: front.url } : {}),
      ...(front.status ? { status: front.status } : {}),
      sections,
    };
  });
}

export function buildContentArtifact(
  documents: ContentDocument[],
): ContentArtifact {
  const seen = new Set<string>();
  for (const document of documents) {
    if (seen.has(document.id)) {
      throw new Error(`Duplicate content document id: ${document.id}`);
    }
    seen.add(document.id);
  }

  return {
    version: 1,
    documents: [...documents].sort((left, right) =>
      left.id.localeCompare(right.id),
    ),
  };
}

export function documentsFromSources({
  learningPathsRaw,
  portfolioRaw,
  markdown,
}: {
  learningPathsRaw?: string | undefined;
  portfolioRaw?: string | undefined;
  markdown?: Array<{ path: string; raw: string }> | undefined;
}): ContentArtifact {
  return buildContentArtifact([
    ...(learningPathsRaw ? learningPathDocuments(parseLearningPaths(learningPathsRaw)) : []),
    ...(portfolioRaw ? projectDocuments(parsePortfolioArtifact(portfolioRaw)) : []),
    ...(markdown ? markdownDocuments(markdown) : []),
  ]);
}
