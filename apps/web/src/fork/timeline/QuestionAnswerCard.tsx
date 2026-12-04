// fork: structured ask Q&A decision card for the timeline (Wave 2A).

import type { UserInputAttachmentAnswerPayload } from "@t3tools/contracts";
import {
  getQuestionAnswerText,
  userInputRequestQuestions,
} from "@t3tools/client-runtime/work-log/user-input";
import { use } from "react";

import { useAssetUrls } from "~/assets/assetUrls";
import { TimelineRowCtx } from "~/components/chat/timelineRowContext";

export function QuestionAnswerCard({
  answer,
  questions,
}: {
  readonly answer: UserInputAttachmentAnswerPayload;
  readonly questions: ReturnType<typeof userInputRequestQuestions>;
}) {
  const { activeThreadEnvironmentId } = use(TimelineRowCtx);
  const attachments = Object.values(answer.attachmentsByQuestionId).flat();
  const resources = attachments.map((attachment) => ({
    _tag: "attachment" as const,
    attachmentId: attachment.id,
  }));
  const urls = useAssetUrls(activeThreadEnvironmentId, resources);
  const questionIds = [
    ...new Set([
      ...Object.keys(answer.questionTextById ?? {}),
      ...Object.keys(answer.answers),
      ...Object.keys(answer.attachmentsByQuestionId),
    ]),
  ];
  return (
    <div className="ms-7 mt-2 space-y-2" onClick={(event) => event.stopPropagation()}>
      {questionIds.map((questionId) => {
        const answerText = getQuestionAnswerText(
          answer.answers[questionId],
          questions?.find((question) => question.id === questionId),
        );
        const questionText = answer.questionTextById?.[questionId];
        const questionAttachments = answer.attachmentsByQuestionId[questionId] ?? [];
        return (
          <div key={questionId} className="rounded-lg border border-border/65 bg-card/45 p-2.5">
            {questionText ? (
              <p className="text-xs font-medium text-muted-foreground wrap-anywhere whitespace-pre-wrap">
                {questionText}
              </p>
            ) : null}
            {answerText ? (
              <p className="mt-1.5 rounded-md bg-muted/55 px-2 py-1 text-sm font-medium text-foreground wrap-anywhere whitespace-pre-wrap">
                {answerText}
              </p>
            ) : null}
            {questionAttachments.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-2">
                {questionAttachments.map((attachment) => {
                  const url = urls[attachments.indexOf(attachment)];
                  return (
                    <a
                      key={attachment.id}
                      href={url ?? undefined}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs underline"
                    >
                      {attachment.type === "image" && url ? (
                        <img
                          src={url}
                          alt={attachment.name}
                          className="h-20 max-w-32 rounded object-contain"
                        />
                      ) : (
                        attachment.name
                      )}
                    </a>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
