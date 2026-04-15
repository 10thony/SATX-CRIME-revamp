export const CKAN_BASE_URL =
  "https://data.sanantonio.gov/api/3/action/datastore_search";

export const CKAN_PAGE_SIZE = 1000;
export const CKAN_THROTTLE_MS = 500;

export type DatasetName = "crimes" | "arrests" | "calls";

export const DATASET_CONFIG = {
  crimes: {
    resourceId: "f36bb931-8fb4-481c-83d9-a3589108bb20",
    sort: "Report_Date desc",
    dateField: "Report_Date",
  },
  arrests: {
    resourceId: "5bf98f1b-25c2-488c-aba7-082d7f8d38aa",
    sort: "Report_Date desc",
    dateField: "Report_Date",
  },
  calls: {
    resourceId: "9cb17985-ac16-49a6-ad69-6fe5ad8f2bf5",
    sort: "Response_Date desc",
    dateField: "Response_Date",
  },
} as const;

export type CkanRecord = Record<string, unknown>;

type CkanResponse = {
  success: boolean;
  result?: {
    records?: CkanRecord[];
    total?: number;
  };
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function normalizeDateString(dataset: DatasetName, value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) {
    return null;
  }
  if (dataset === "calls") {
    return value.split(" ")[0] ?? null;
  }
  return value;
}

export async function fetchDatasetPage(args: {
  dataset: DatasetName;
  offset: number;
  limit?: number;
}): Promise<{ records: CkanRecord[]; total: number }> {
  const { dataset, offset, limit = CKAN_PAGE_SIZE } = args;
  const config = DATASET_CONFIG[dataset];
  const url = new URL(CKAN_BASE_URL);
  url.searchParams.set("resource_id", config.resourceId);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("sort", config.sort);

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`CKAN request failed (${dataset}): ${response.status}`);
  }

  const body = (await response.json()) as CkanResponse;
  if (!body.success) {
    throw new Error(`CKAN returned unsuccessful response for ${dataset}`);
  }

  return {
    records: body.result?.records ?? [],
    total: Number(body.result?.total ?? 0),
  };
}

export async function fetchDatasetRecords(args: {
  dataset: DatasetName;
  days: number;
  fetchAll?: boolean;
  shouldStop?: () => Promise<boolean> | boolean;
  onPageFetched?: (details: {
    page_records_data: CkanRecord[];
    page_records: number;
    fetched_total: number;
    total_available: number;
    offset: number;
  }) => Promise<void> | void;
}): Promise<{ records: CkanRecord[]; startDate: string; endDate: string; stopped: boolean }> {
  const { dataset, fetchAll = false, onPageFetched, shouldStop } = args;
  const config = DATASET_CONFIG[dataset];
  const effectiveDays = dataset === "calls" && fetchAll ? 180 : args.days;

  let offset = 0;
  const allRecords: CkanRecord[] = [];

  while (true) {
    if (await shouldStop?.()) {
      break;
    }
    const url = new URL(CKAN_BASE_URL);
    url.searchParams.set("resource_id", config.resourceId);
    url.searchParams.set("limit", String(CKAN_PAGE_SIZE));
    url.searchParams.set("offset", String(offset));
    url.searchParams.set("sort", config.sort);

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`CKAN request failed (${dataset}): ${response.status}`);
    }

    const body = (await response.json()) as CkanResponse;
    if (!body.success) {
      throw new Error(`CKAN returned unsuccessful response for ${dataset}`);
    }

    const pageRecords = body.result?.records ?? [];
    const totalAvailable = Number(body.result?.total ?? 0);
    if (pageRecords.length === 0) {
      break;
    }
    allRecords.push(...pageRecords);
    await onPageFetched?.({
      page_records_data: pageRecords,
      page_records: pageRecords.length,
      fetched_total: allRecords.length,
      total_available: totalAvailable,
      offset,
    });

    if (await shouldStop?.()) {
      break;
    }

    const uniqueDates = new Set<string>();
    for (const record of allRecords) {
      const date = normalizeDateString(dataset, record[config.dateField]);
      if (date) uniqueDates.add(date);
    }

    if (uniqueDates.size >= effectiveDays) {
      const sortedDates = [...uniqueDates].sort((a, b) => (a < b ? 1 : -1));
      const cutoff = sortedDates[effectiveDays - 1];
      const filtered = allRecords.filter((record) => {
        const date = normalizeDateString(dataset, record[config.dateField]);
        return date !== null && date >= cutoff;
      });
      const filteredDates = filtered
        .map((r) => normalizeDateString(dataset, r[config.dateField]))
        .filter((v): v is string => v !== null)
        .sort();
      return {
        records: filtered,
        startDate: filteredDates[0] ?? "",
        endDate: filteredDates[filteredDates.length - 1] ?? "",
        stopped: false,
      };
    }

    if (pageRecords.length < CKAN_PAGE_SIZE) {
      break;
    }

    offset += CKAN_PAGE_SIZE;
    await sleep(CKAN_THROTTLE_MS);
  }

  const dates = allRecords
    .map((r) => normalizeDateString(dataset, r[config.dateField]))
    .filter((v): v is string => v !== null)
    .sort();

  return {
    records: allRecords,
    startDate: dates[0] ?? "",
    endDate: dates[dates.length - 1] ?? "",
    stopped: Boolean(await shouldStop?.()),
  };
}
