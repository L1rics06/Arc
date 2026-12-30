import { ChatError, type SearchPort } from "../chat/contracts";

type FetchSearch = (url: URL, init: RequestInit) => Promise<Response>;

/** OpenAlex 以词和位置表提供摘要。只还原开头的有限片段，忽略无效位置。 */
function abstract(index: unknown) {
  const words: string[] = [];
  if (index && typeof index === "object") {
    for (const [word, positions] of Object.entries(index)) {
      if (!Array.isArray(positions)) {
        continue;
      }
      for (const position of positions) {
        if (Number.isInteger(position) && position >= 0 && position < 180) {
          words[position] = word.slice(0, 100);
        }
      }
    }
  }
  return words.join(" ").trim();
}

/** 固定检索服务。只接收用户确认过的关键词，不接触会话、模型凭据或原始图片。 */
export function research(key?: string, transport: FetchSearch = fetch): SearchPort {
  const token = key?.trim();
  const name = token ? "Tavily 网页搜索" : "OpenAlex 论文搜索";
  return {
    name,
    async search(query, signal) {
      const url = new URL(
        token ? "https://api.tavily.com/search" : "https://api.openalex.org/works",
      );
      const init: RequestInit = { redirect: "error", signal };
      if (token) {
        init.method = "POST";
        init.headers = { authorization: "Bearer " + token, "content-type": "application/json" };
        init.body = JSON.stringify({ query, max_results: 5, search_depth: "basic" });
      } else {
        url.searchParams.set("search", query);
        url.searchParams.set("per_page", "5");
        url.searchParams.set("select", "id,title,doi,publication_year,abstract_inverted_index");
      }

      signal.throwIfAborted();
      const response = await transport(url, init);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new ChatError(name + "暂不可用（HTTP " + response.status + "），请稍后重试。");
      }

      let size = 0;
      const parts: Uint8Array[] = [];
      for await (const part of response.body) {
        signal.throwIfAborted();
        size += part.length;
        if (size > 1_000_000) {
          throw new ChatError("搜索结果过大，请缩小检索范围。");
        }
        parts.push(part);
      }

      const data = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (!Array.isArray(data?.results)) {
        throw new ChatError("未收到有效的检索结果。");
      }
      return data.results.slice(0, 5).flatMap((item: Record<string, unknown>) => {
        const link = token ? item?.url : (item?.doi ?? item?.id);
        if (typeof item?.title !== "string" || typeof link !== "string" || link.length > 2048) {
          return [];
        }
        const target = URL.parse(link);
        if (target?.protocol !== "https:" || target.username || target.password) {
          return [];
        }
        const year =
          !token && Number.isInteger(item.publication_year)
            ? " (" + item.publication_year + ")"
            : "";
        const content = token ? item.content : abstract(item.abstract_inverted_index);
        return [
          {
            title: item.title.slice(0, 240) + year,
            url: target.href,
            excerpt: typeof content === "string" ? content.slice(0, 1200) : "",
          },
        ];
      });
    },
  };
}
