import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { AcpAdapterFlavor } from "@t3tools/provider-acp/server/adapter";
import * as Schema from "effect/Schema";

const isFormSchema = Schema.is(
  Schema.Struct({ properties: Schema.Record(Schema.String, Schema.Unknown) }),
);

const ChoiceSchema = Schema.Struct({
  const: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  description: Schema.optional(Schema.String),
});

const isSingleSelectQuestion = Schema.is(
  Schema.Struct({
    title: TrimmedNonEmptyString,
    description: Schema.optional(Schema.String),
    type: Schema.Literal("string"),
    oneOf: Schema.Array(ChoiceSchema),
  }),
);

const isOtherCompanionField = Schema.is(
  Schema.Struct({
    type: Schema.Literal("string"),
    title: TrimmedNonEmptyString,
  }),
);

// oxlint-disable-next-line t3code/no-em-dash-copy -- exact wire title suffix emitted by mcode 0.8.9 for __other companion fields
const OTHER_TITLE_SUFFIX = "\u2014 Other";

function isChoiceProperty(field: unknown): boolean {
  return (
    typeof field === "object" &&
    field !== null &&
    ("oneOf" in field || "enum" in field || "anyOf" in field)
  );
}

function findCompanionKey(
  stepId: string,
  stepTitle: string,
  properties: Readonly<Record<string, unknown>>,
): string | undefined {
  const expectedTitle = `${stepTitle.trim()} ${OTHER_TITLE_SUFFIX}`;
  let candidate = `${stepId}__other`;
  // mcode appends "_" if `${stepId}__other` collides with another step id; cap lookup safely.
  for (let attempt = 0; attempt < 8; attempt++) {
    if (Object.hasOwn(properties, candidate)) {
      const companion = properties[candidate];
      if (
        !isChoiceProperty(companion) &&
        isOtherCompanionField(companion) &&
        companion.title.trim() === expectedTitle
      ) {
        return candidate;
      }
      // Occupied by a colliding step id: keep appending "_" to mirror mcode's collision suffixing.
    }
    candidate += "_";
  }
  return undefined;
}

/**
 * Consolidates MiniMax Code `elicitation/create` (`mode: "form"`) single-select questions
 * that pair `<stepId>` (`oneOf`) with `<stepId>__other` (`title: "<question> — Other"`).
 * Multi-select (`type: "array"`) or unrecognised forms return `undefined` so the shared ACP
 * elicitation parser handles them without hiding fields.
 */
export const extractMcodeElicitationForm: NonNullable<
  AcpAdapterFlavor["extractElicitationForm"]
> = (request) => {
  if (request.mode !== "form" || !isFormSchema(request.requestedSchema)) return undefined;
  const { properties } = request.requestedSchema;
  const entries = Object.entries(properties);
  if (entries.length === 0) return undefined;

  const companionByStepId = new Map<string, string>();
  const companionKeys = new Set<string>();
  const questions: Array<OrchestrationV2UserInputQuestion> = [];

  for (const [id, field] of entries) {
    if (!isSingleSelectQuestion(field)) continue;
    const companionKey = findCompanionKey(id, field.title, properties);
    if (companionKey !== undefined) {
      companionByStepId.set(id, companionKey);
      companionKeys.add(companionKey);
    }
  }

  // Only intercept forms that actually contain at least one MiniMax `__other` companion pair.
  if (companionByStepId.size === 0) return undefined;

  for (const [id, field] of entries) {
    if (companionKeys.has(id)) continue;
    if (!isSingleSelectQuestion(field) || field.oneOf.length === 0) {
      return undefined;
    }
    questions.push({
      id,
      header: field.description?.trim() || `Question ${questions.length + 1}`,
      question: field.title,
      options: field.oneOf.map((option) => ({
        label: option.title,
        value: option.const,
        description: option.description?.trim() || option.title,
      })),
      ...(companionByStepId.has(id) ? {} : { allowCustomAnswer: false }),
    });
  }

  if (questions.length === 0 || questions.length + companionKeys.size !== entries.length) {
    return undefined;
  }

  return {
    questions,
    respond: (answers) => {
      const content: Record<string, string> = {};
      for (const question of questions) {
        const answer = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
        if (answer === undefined) continue;
        if (typeof answer !== "string" || !answer.trim()) return { action: "cancel" };
        if (question.options.some((option) => option.value === answer)) {
          content[question.id] = answer;
          continue;
        }
        const companionKey = companionByStepId.get(question.id);
        if (companionKey === undefined) return { action: "cancel" };
        content[companionKey] = answer;
      }
      return { action: "accept", content };
    },
  };
};

const QUESTIONNAIRE_OPTION_PATTERN = /^(questionnaire:[^:]+:(?:[^:]+:)?)(.+)$/;

/**
 * Handles MiniMax Code's legacy `session/request_permission` questionnaire fallback
 * (`toolCall.kind === "other"` with `questionnaire:<reqId>:[<stepId>:]<optionId>` options)
 * without misclassifying ordinary tool permission requests.
 */
export const extractMcodePermissionQuestion: NonNullable<
  AcpAdapterFlavor["extractPermissionQuestion"]
> = (request) => {
  if (request.toolCall.kind !== "other" || request.options.length === 0) return undefined;

  let sharedPrefix: string | undefined;
  const choices: Array<{
    readonly label: string;
    readonly value: string;
    readonly description: string;
  }> = [];
  let cancelOptionId: string | undefined;

  for (const option of request.options) {
    const match = QUESTIONNAIRE_OPTION_PATTERN.exec(option.optionId);
    if (match === null) return undefined;
    const prefix = match[1];
    const suffix = match[2];
    if (prefix === undefined || suffix === undefined) return undefined;
    if (sharedPrefix === undefined) {
      sharedPrefix = prefix;
    } else if (sharedPrefix !== prefix) {
      return undefined;
    }

    if (option.kind === "reject_once" || suffix === "cancel") {
      cancelOptionId ??= option.optionId;
      continue;
    }
    if (option.kind !== "allow_once") return undefined;

    const label = option.name.trim() || suffix;
    choices.push({
      label,
      value: option.optionId,
      description: label,
    });
  }

  if (sharedPrefix === undefined || choices.length === 0) return undefined;

  const questionId = request.toolCall.toolCallId.trim() || sharedPrefix;
  const questionText = request.toolCall.title?.trim() || "Choose an option";

  return {
    question: {
      id: questionId,
      header: "Question",
      question: questionText,
      options: choices,
      allowCustomAnswer: false,
    },
    respond: (answers) => {
      const answer = Object.hasOwn(answers, questionId) ? answers[questionId] : undefined;
      if (typeof answer === "string") {
        const matched = choices.find(
          (choice) => choice.value === answer || choice.label === answer,
        );
        if (matched !== undefined) {
          return { outcome: { outcome: "selected", optionId: matched.value } };
        }
      }
      if (cancelOptionId !== undefined) {
        return { outcome: { outcome: "selected", optionId: cancelOptionId } };
      }
      return { outcome: { outcome: "cancelled" } };
    },
  };
};
