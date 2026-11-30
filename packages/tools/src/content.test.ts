import { describe, expect, it } from "vitest";
import {
  createContentIndex,
  createReadContentModule,
  createSearchContentModule,
  parseContentArtifact,
  type ContentDocument,
} from "./content.js";

const CONTEXT = { sessionId: "test-session", clientKey: "test-client" };

const DOCUMENTS: ContentDocument[] = [
  {
    id: "projects/sticker-agent",
    collection: "projects",
    title: "Sticker Agent",
    summary: "A WhatsApp assistant that makes stickers, backed by Postgres.",
    tags: ["typescript", "postgres", "whatsapp", "webhooks"],
    aliases: ["sticker bot"],
    sections: [
      {
        id: "overview",
        heading: "Overview",
        text: "A WhatsApp assistant that turns text and media into stickers.",
      },
      {
        id: "reliability",
        heading: "Surviving restarts",
        text: "Messages are buffered in Postgres and replayed after a restart. This is the durable ingestion path.",
      },
    ],
  },
  {
    id: "learning-paths/langchain-python",
    collection: "learning-paths",
    title: "LangChain for Python",
    summary: "Build agents and RAG pipelines with LangChain.",
    tags: ["langchain", "python", "rag", "agents"],
    aliases: ["langchain python"],
    sections: [
      {
        id: "overview",
        heading: "Overview",
        text: "An intermediate path about building agents with LangChain.",
      },
      {
        id: "course-rag-evaluation",
        heading: "Course: RAG evaluation",
        text: "Evaluating retrieval augmented generation systems.",
      },
    ],
  },
];

function harness(documents: ContentDocument[] = DOCUMENTS) {
  const index = createContentIndex(documents);
  return {
    search: createSearchContentModule(index).create(CONTEXT),
    read: createReadContentModule(index).create(CONTEXT),
  };
}

describe("search_content", () => {
  it("finds a section by a term in its body", async () => {
    const result = (await harness().search.execute({ query: "durable ingestion" })) as {
      results: Array<{ id: string; sectionId: string }>;
    };

    expect(result.results[0]).toMatchObject({
      id: "projects/sticker-agent",
      sectionId: "reliability",
    });
  });

  it("filters by collection", async () => {
    const result = (await harness().search.execute({
      query: "python",
      collection: "learning-paths",
    })) as { results: Array<{ collection: string }> };

    expect(result.results.length).toBeGreaterThan(0);
    expect(result.results.every((entry) => entry.collection === "learning-paths")).toBe(true);
  });

  it("ranks a title match above a passing mention", async () => {
    const result = (await harness().search.execute({ query: "langchain" })) as {
      results: Array<{ id: string }>;
    };

    expect(result.results[0]?.id).toBe("learning-paths/langchain-python");
  });

  it("returns no results and a retry hint instead of guessing", async () => {
    const result = (await harness().search.execute({ query: "kafka" })) as {
      totalMatches: number;
      results: unknown[];
      hint?: string;
    };

    expect(result.totalMatches).toBe(0);
    expect(result.results).toEqual([]);
    expect(result.hint).toContain("broader capability");
  });

  it("respects the limit", async () => {
    const result = (await harness().search.execute({
      query: "postgres",
      limit: 1,
    })) as { results: unknown[] };

    expect(result.results).toHaveLength(1);
  });

  it("rejects an empty query and an out-of-range limit", async () => {
    const { search } = harness();

    expect(() => search.execute({ query: "  " })).toThrow();
    expect(() => search.execute({ query: "postgres", limit: 11 })).toThrow();
  });
});

describe("read_content", () => {
  it("returns every section for a small document", async () => {
    const result = (await harness().read.execute({
      id: "projects/sticker-agent",
    })) as { sections: Array<{ id: string }> };

    expect(result.sections.map((section) => section.id)).toEqual([
      "overview",
      "reliability",
    ]);
  });

  it("reads one section by id or heading", async () => {
    const { read } = harness();

    const byId = (await read.execute({
      id: "projects/sticker-agent",
      sectionId: "reliability",
    })) as { section: { heading: string } };
    expect(byId.section.heading).toBe("Surviving restarts");

    const byHeading = (await read.execute({
      id: "projects/sticker-agent",
      sectionId: "surviving restarts",
    })) as { section: { id: string } };
    expect(byHeading.section.id).toBe("reliability");
  });

  it("reports an unknown document without throwing", async () => {
    const result = (await harness().read.execute({ id: "projects/nope" })) as {
      found: boolean;
    };

    expect(result.found).toBe(false);
  });

  it("returns an outline instead of a large document", async () => {
    const large: ContentDocument = {
      ...DOCUMENTS[0]!,
      sections: [
        {
          id: "long",
          heading: "Long section",
          text: "word ".repeat(2000),
        },
      ],
    };
    const result = (await harness([large]).read.execute({
      id: "projects/sticker-agent",
    })) as { outline: Array<{ id: string }>; sections?: unknown };

    expect(result.sections).toBeUndefined();
    expect(result.outline).toEqual([{ id: "long", heading: "Long section", preview: expect.any(String) }]);
  });
});

describe("parseContentArtifact", () => {
  it("parses a valid artifact", () => {
    expect(
      parseContentArtifact(JSON.stringify({ version: 1, documents: DOCUMENTS })),
    ).toHaveLength(2);
  });

  it("rejects an invalid document", () => {
    expect(() =>
      parseContentArtifact(
        JSON.stringify({
          version: 1,
          documents: [{ ...DOCUMENTS[0], sections: [] }],
        }),
      ),
    ).toThrow();
  });
});
