import { useCallback, useEffect, useState } from "react";
import type { Transaction } from "../shared/models";
import { api } from "./api";

type Batch = {
  items: Transaction[];
  total: number;
  page: number;
  limit: number;
  contributionTotal?: number;
};

type Results = Batch & { query: string; version: number };

export function useTransactionRows(query: string, version: number) {
  const [request, setRequest] = useState({ query, pages: 1 });
  const [data, setData] = useState<Results | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  if (request.query !== query) setRequest({ query, pages: 1 });

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError(null);
    async function load() {
      const params = new URLSearchParams(request.query);
      const fetchPage = (page: number) => {
        params.set("page", String(page));
        return api<Batch>("/transactions?" + params, { signal });
      };
      // Scrolling only fetches the next batch. Edits can move rows across
      // boundaries, so refresh the loaded range together without clearing it.
      const append =
        data?.query === request.query &&
        data.version === version &&
        request.pages === data.page + 1;
      let result = await fetchPage(append ? request.pages : 1);
      if (append) {
        const ids = new Set(data.items.map((item) => item.id));
        if (
          result.total === data.total &&
          !result.items.some((item) => ids.has(item.id))
        ) {
          return { ...result, items: [...data.items, ...result.items] };
        }
        // Another writer shifted the results between requests.
        result = await fetchPage(1);
      }
      const items = [...result.items];
      while (
        !signal.aborted &&
        result.page < request.pages &&
        result.page * result.limit < result.total
      ) {
        result = await fetchPage(result.page + 1);
        items.push(...result.items);
      }
      return { ...result, items };
    }
    load()
      .then((result) => {
        if (!signal.aborted)
          setData({ ...result, query: request.query, version });
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [request, version]);

  const current = data?.query === query ? data : null;
  const page = current?.page ?? 0;
  const loadMore = useCallback(
    () => setRequest({ query, pages: page + 1 }),
    [query, page],
  );
  return {
    data: current,
    setData,
    loading: loading || (!current && !error),
    error,
    retry: () => setRequest({ ...request }),
    loadMore:
      current &&
      current.version === version &&
      !loading &&
      !error &&
      page * current.limit < current.total
        ? loadMore
        : undefined,
  };
}
