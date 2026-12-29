import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { evaluate } from "@mdx-js/mdx";
import type { Expression, SpreadElement } from "estree";
import matter from "gray-matter";
import type { Root, RootContent } from "hast";
import { cache } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { VFile } from "vfile";
import { z } from "zod";
import { buildSearchCatalog } from "@/lib/search/catalog";
import {
  disciplineIds,
  disciplines,
  type Article,
  type Discipline,
  type Frontmatter,
  type SearchEntry,
  type TocItem,
} from "@/types/content";

const nonEmpty = z.string().trim().min(1);
export const frontmatterSchema: z.ZodType<Frontmatter> = z
  .object({
    title: nonEmpty,
    subtitle: nonEmpty,
    discipline: z.enum(disciplineIds),
    chapter: z.number().int().positive(),
    summary: nonEmpty,
    tags: z.array(nonEmpty).min(1),
    formulas: z.array(nonEmpty).min(1),
    readingMinutes: z.number().int().positive(),
  })
  .strict()
  .refine((data) => data.chapter <= disciplines[data.discipline].topics.length, {
    message: "章节超出学科专题范围",
    path: ["chapter"],
  });

// Only read table literals. Expressions in MDX attributes are never evaluated for search.
function tableText(node: Expression | SpreadElement | null): string {
  if (node?.type === "ArrayExpression") return node.elements.map(tableText).join(" ");
  return node?.type === "Literal" ? String(node.value) : "";
}

function plainText(node: RootContent): string {
  if (node.type === "text") return node.value;
  if (!("children" in node)) return "";

  const body = node.children.map(plainText).join("");
  if (node.type === "element" && node.properties.className?.includes("language-math")) {
    if (node.properties.className.includes("math-display")) return "";
    return /[\\{}]/.test(body) ? "…" : body;
  }
  if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement") {
    const labels = node.attributes.map((attr) => {
      if (attr.type !== "mdxJsxAttribute") return "";
      if (typeof attr.value === "string") {
        return ["title", "caption", "note"].includes(attr.name) ? attr.value : "";
      }
      if (node.name !== "MetricTable" || !["columns", "rows"].includes(attr.name)) return "";
      const statement = attr.value?.data?.estree?.body[0];
      return statement?.type === "ExpressionStatement" ? tableText(statement.expression) : "";
    });
    return [...labels, body].join(" ");
  }
  return body;
}

// Read the same heading IDs as the rendered document before KaTeX duplicates math in HTML and MathML.
function extractSections(tree: Root, toc: TocItem[], sections: SearchEntry["sections"]) {
  const intro = { id: "", title: "", text: "" };
  sections.push(intro);
  let section = intro;
  for (const node of tree.children) {
    const text = plainText(node).replace(/\s+/g, " ").trim();
    if (node.type === "element" && (node.tagName === "h2" || node.tagName === "h3")) {
      const id = node.properties.id;
      if (!id || !text) throw new Error("章节标题与锚点不能为空");
      toc.push({ id, title: text, depth: node.tagName === "h2" ? 2 : 3 });
      section = { id, title: text, text: "" };
      sections.push(section);
    } else if (text) {
      section.text += (section.text ? " " : "") + text;
    }
  }
}

function checkMath() {
  return (_tree: Root, file: VFile) => {
    const error = file.messages.find((message) => message.source === "rehype-katex");
    if (error) throw error;
  };
}

async function readArticle(discipline: Discipline, filename: string): Promise<Article> {
  const path = join(process.cwd(), "content", discipline, filename);
  const slug = filename.slice(0, -".mdx".length);
  const { data, content } = matter(await readFile(path, "utf8"));
  const parsed = frontmatterSchema.safeParse(data);
  if (!parsed.success) throw new Error(`${filename}: ${parsed.error.message}`);
  if (parsed.data.discipline !== discipline) throw new Error(`${filename} 的学科与目录不符`);

  const toc: TocItem[] = [];
  const sections: SearchEntry["sections"] = [];
  const { default: Content } = await evaluate({ value: content, path }, {
    Fragment,
    jsx,
    jsxs,
    remarkPlugins: [remarkGfm, remarkMath],
    rehypePlugins: [
      rehypeSlug,
      () => (tree: Root) => extractSections(tree, toc, sections),
      rehypeKatex,
      checkMath,
    ],
  });
  return { ...parsed.data, slug, href: `/knowledge/${discipline}/${slug}/`, toc, sections, Content };
}

export const getArticles = cache(async (): Promise<Article[]> => {
  const byDiscipline = await Promise.all(disciplineIds.map(async (discipline) => {
    const files = await readdir(join(process.cwd(), "content", discipline));
    const articles = await Promise.all(
      files.filter((name) => name.endsWith(".mdx")).map((name) => readArticle(discipline, name)),
    );
    return articles.sort((a, b) => a.chapter - b.chapter);
  }));
  return byDiscipline.flat();
});

export const getSearchIndex = cache(async (): Promise<SearchEntry[]> => {
  const articles = await getArticles();
  return articles.map(({ Content, toc, ...entry }) => entry);
});

export const getSearchCatalog = cache(async () => buildSearchCatalog(await getSearchIndex()));
