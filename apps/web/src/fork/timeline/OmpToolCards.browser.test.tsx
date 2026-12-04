import type { TimelineRowSharedState } from "~/components/chat/timelineRowContext";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { OmpSkillClusterRow } from "./OmpSkillClusterRow";
import {
  OmpDiagnosticsCard,
  OmpDiagnosticsCountBadge,
  OmpEvalNotebookCard,
  OmpWaitJobsCard,
  OmpWebReadLink,
} from "./OmpToolCards";
import type { OmpDiagnosticsMeta, OmpEvalMeta, OmpWaitMeta } from "./ompPayloads";

const EVAL_META: OmpEvalMeta = {
  language: "python",
  title: "probe the cache",
  cells: [
    {
      id: "cell-0",
      language: "python",
      title: "first cell",
      code: "print('hello')",
      output: "hello output",
      imageCount: 2,
    },
  ],
};

const WAIT_META: OmpWaitMeta = {
  interrupted: true,
  jobs: [
    {
      id: "j1",
      label: "build the app",
      kind: "shell",
      status: "completed",
      durationMs: 12_400,
      error: null,
    },
    {
      id: "j2",
      label: "run the tests",
      kind: null,
      status: "failed",
      durationMs: null,
      error: "exited with code 2",
    },
  ],
};

const DIAGNOSTICS_META: OmpDiagnosticsMeta = {
  server: "typescript",
  summary: "2 problems found",
  diagnostics: [
    { id: "0", severity: "error", message: "type mismatch", location: "a.ts:3:7" },
    { id: "1", severity: "warning", message: "unused variable", location: "b.ts:1" },
  ],
  errorCount: 1,
  warningCount: 1,
};

it("renders an eval payload as a notebook cell with a language pill and separated output", async () => {
  await using screen = await render(<OmpEvalNotebookCard meta={EVAL_META} />);

  await expect.element(screen.getByText("probe the cache")).toBeVisible();
  await expect.element(screen.getByText("python")).toBeVisible();
  await expect.element(screen.getByText("first cell")).toBeVisible();
  await expect.element(screen.getByText("hello output")).toBeVisible();
  await expect.element(screen.getByText("2")).toBeVisible();
  // Highlighting may fall back to plain text, so assert the code either way.
  expect(screen.container.textContent).toContain("print('hello')");
});

it("renders wait jobs with semantic status, durations and the interrupted notice", async () => {
  await using screen = await render(<OmpWaitJobsCard meta={WAIT_META} />);

  await expect
    .element(screen.getByText("The wait was interrupted before every job finished."))
    .toBeVisible();
  await expect.element(screen.getByText("build the app")).toBeVisible();
  await expect.element(screen.getByText("run the tests")).toBeVisible();
  await expect.element(screen.getByText("shell")).toBeVisible();
  await expect.element(screen.getByText("Completed")).toBeVisible();
  await expect.element(screen.getByText("Failed")).toBeVisible();
  await expect.element(screen.getByText("12.4s")).toBeVisible();
  await expect.element(screen.getByText("exited with code 2")).toBeVisible();
});

it("says so when a wait payload has no jobs", async () => {
  await using screen = await render(<OmpWaitJobsCard meta={{ jobs: [], interrupted: false }} />);
  await expect.element(screen.getByText("No background jobs.")).toBeVisible();
});

it("renders diagnostics with a server badge and severity-styled lines", async () => {
  await using screen = await render(<OmpDiagnosticsCard meta={DIAGNOSTICS_META} />);

  await expect.element(screen.getByText("typescript")).toBeVisible();
  await expect.element(screen.getByText("2 problems found")).toBeVisible();
  await expect.element(screen.getByText("2 diagnostics")).toBeVisible();
  await expect.element(screen.getByText("Error")).toBeVisible();
  await expect.element(screen.getByText("Warning")).toBeVisible();
  await expect.element(screen.getByText("type mismatch")).toBeVisible();
  await expect.element(screen.getByText("a.ts:3:7")).toBeVisible();
});

it("says so when a diagnostics payload lists nothing", async () => {
  await using screen = await render(
    <OmpDiagnosticsCard
      meta={{
        server: null,
        summary: null,
        diagnostics: [],
        errorCount: 0,
        warningCount: 0,
      }}
    />,
  );
  await expect.element(screen.getByText("No diagnostics.")).toBeVisible();
  await expect.element(screen.getByText("0 diagnostics")).toBeVisible();
});

it("picks the diagnostics count badge variant from the worst severity", async () => {
  await using screen = await render(
    <>
      <OmpDiagnosticsCountBadge meta={DIAGNOSTICS_META} />
      <OmpDiagnosticsCountBadge
        meta={{ ...DIAGNOSTICS_META, errorCount: 0, diagnostics: DIAGNOSTICS_META.diagnostics }}
      />
      <OmpDiagnosticsCountBadge
        meta={{
          ...DIAGNOSTICS_META,
          errorCount: 0,
          warningCount: 0,
          diagnostics: DIAGNOSTICS_META.diagnostics,
        }}
      />
    </>,
  );

  const badges = screen.getByText("2 diagnostics").all();
  expect(badges).toHaveLength(3);
  await expect.element(badges[0]!).toHaveClass(/text-destructive-foreground/u);
  await expect.element(badges[1]!).toHaveClass(/text-warning-foreground/u);
  await expect.element(badges[2]!).toHaveClass(/text-secondary-foreground/u);
});

it("toggles inline inspection for a selected skill pill", async () => {
  await using screen = await render(
    <OmpSkillClusterRow
      skills={[
        { id: "1", name: "openviking-memory" },
        { id: "2", name: "firecrawl" },
      ]}
      renderSkillDetail={(id) => <p>{`detail-${id}`}</p>}
    />,
  );

  await expect.element(screen.getByText("Loaded 2 skills")).toBeVisible();
  const pill = screen.getByRole("button", { name: "firecrawl" });
  await expect.element(pill).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("detail-2")).not.toBeInTheDocument();

  await pill.click();
  await expect.element(pill).toHaveAttribute("aria-expanded", "true");
  await expect.element(screen.getByText("detail-2")).toBeVisible();

  await pill.click();
  await expect.element(pill).toHaveAttribute("aria-expanded", "false");
  await expect.element(screen.getByText("detail-2")).not.toBeInTheDocument();
});

it("renders a verified web read target as a safe link without a third-party favicon", async () => {
  const ctx = { threadRef: null } as unknown as TimelineRowSharedState;
  await using screen = await render(
    <TimelineRowCtx value={ctx}>
      <OmpWebReadLink href="https://example.com/a?b=1" />
    </TimelineRowCtx>,
  );

  const link = screen.getByRole("link", { name: /example.com/u });
  await expect.element(link).toHaveAttribute("href", "https://example.com/a?b=1");
  await expect.element(link).toHaveAttribute("target", "_blank");
  await expect.element(link).toHaveAttribute("rel", "noreferrer");
  expect(screen.container.querySelector("img")).toBeNull();
});
