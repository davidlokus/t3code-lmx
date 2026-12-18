import { assert, describe, it } from "@effect/vitest";
import type * as EffectAcpSchema from "effect-acp/compat";

import { extractMcodeElicitationForm, extractMcodePermissionQuestion } from "./elicitation.ts";

describe("MiniMax Code elicitation and permission question extraction", () => {
  it("consolidates single-select choice fields paired with __other companion fields", () => {
    const request: EffectAcpSchema.CreateElicitationRequest = {
      sessionId: "mvs_123",
      mode: "form",
      message: "Choose deployment target",
      requestedSchema: {
        type: "object",
        properties: {
          target: {
            type: "string",
            title: "Where should we deploy?",
            description: "Deployment",
            oneOf: [
              { const: "staging", title: "Staging", description: "Pre-production cluster" },
              { const: "prod", title: "Production" },
            ],
          },
          target__other: {
            type: "string",
            title: "Where should we deploy? — Other",
          },
        },
        required: ["target"],
      },
    };

    const form = extractMcodeElicitationForm(request);
    assert.isDefined(form);
    assert.equal(form?.questions.length, 1);
    assert.deepEqual(form?.questions[0], {
      id: "target",
      header: "Deployment",
      question: "Where should we deploy?",
      options: [
        { label: "Staging", value: "staging", description: "Pre-production cluster" },
        { label: "Production", value: "prod", description: "Production" },
      ],
    });

    assert.deepEqual(form?.respond({ target: "staging" }), {
      action: "accept",
      content: { target: "staging" },
    });
    assert.deepEqual(form?.respond({ target: "canary-eu" }), {
      action: "accept",
      content: { target__other: "canary-eu" },
    });
    assert.deepEqual(form?.respond({ target: "   " }), { action: "cancel" });
  });

  it("handles occupied __other collisions, restricts free text without companions, and falls back for multi-select or unknown fields", () => {
    // Real collision: another step is literally named "step1__other", so mcode suffixes the companion to "step1__other_".
    const collidedRequest: EffectAcpSchema.CreateElicitationRequest = {
      sessionId: "mvs_123",
      mode: "form",
      message: "Pick",
      requestedSchema: {
        type: "object",
        properties: {
          step1: {
            type: "string",
            title: "Pick framework",
            oneOf: [{ const: "vite", title: "Vite" }],
          },
          step1__other: {
            type: "string",
            title: "Pick bundler mode — Other",
            oneOf: [{ const: "esm", title: "ESM" }],
          },
          step1__other_: {
            type: "string",
            title: "Pick framework — Other",
          },
        },
      },
    };
    const collided = extractMcodeElicitationForm(collidedRequest);
    assert.isDefined(collided);
    assert.equal(collided?.questions.length, 2);
    assert.isUndefined(collided?.questions[0]?.allowCustomAnswer);
    assert.equal(collided?.questions[1]?.allowCustomAnswer, false);
    assert.deepEqual(collided?.respond({ step1: "Rollup", step1__other: "esm" }), {
      action: "accept",
      content: { step1__other_: "Rollup", step1__other: "esm" },
    });

    const multiSelectRequest: EffectAcpSchema.CreateElicitationRequest = {
      sessionId: "mvs_123",
      mode: "form",
      message: "Pick many",
      requestedSchema: {
        type: "object",
        properties: {
          features: {
            type: "array",
            title: "Features",
            items: { anyOf: [{ const: "a", title: "A" }] },
          },
          features__other: {
            type: "string",
            title: "Features — Other",
          },
        },
      },
    };
    assert.isUndefined(extractMcodeElicitationForm(multiSelectRequest));

    const unknownFieldRequest: EffectAcpSchema.CreateElicitationRequest = {
      sessionId: "mvs_123",
      mode: "form",
      message: "Mixed form",
      requestedSchema: {
        type: "object",
        properties: {
          choice: {
            type: "string",
            title: "Choice",
            oneOf: [{ const: "a", title: "A" }],
          },
          choice__other: {
            type: "string",
            title: "Choice — Other",
          },
          extraNote: {
            type: "string",
            title: "Extra note",
          },
        },
      },
    };
    assert.isUndefined(extractMcodeElicitationForm(unknownFieldRequest));

    const nonMcodeOtherTitleRequest: EffectAcpSchema.CreateElicitationRequest = {
      sessionId: "mvs_123",
      mode: "form",
      message: "Unrelated __other field",
      requestedSchema: {
        type: "object",
        properties: {
          choice: {
            type: "string",
            title: "Choice",
            oneOf: [{ const: "a", title: "A" }],
          },
          choice__other: {
            type: "string",
            title: "Secondary notes",
          },
        },
      },
    };
    assert.isUndefined(extractMcodeElicitationForm(nonMcodeOtherTitleRequest));
  });

  it("extracts legacy request_permission questionnaire fallback without catching normal tool approvals", () => {
    const questionnairePermission: EffectAcpSchema.RequestPermissionRequest = {
      sessionId: "mvs_123",
      toolCall: {
        toolCallId: "req-42:step-1",
        title: "Which package manager should we use?",
        kind: "other",
        status: "pending",
      },
      options: [
        { optionId: "questionnaire:req-42:step-1:pnpm", name: "pnpm", kind: "allow_once" },
        { optionId: "questionnaire:req-42:step-1:npm", name: "npm", kind: "allow_once" },
        {
          optionId: "questionnaire:req-42:step-1:cancel",
          name: "Reply in chat instead",
          kind: "reject_once",
        },
      ],
    };

    const extracted = extractMcodePermissionQuestion(questionnairePermission);
    assert.isDefined(extracted);
    assert.equal(extracted?.question.question, "Which package manager should we use?");
    assert.equal(extracted?.question.allowCustomAnswer, false);
    assert.deepEqual(
      extracted?.question.options.map((o) => ({ label: o.label, value: o.value })),
      [
        { label: "pnpm", value: "questionnaire:req-42:step-1:pnpm" },
        { label: "npm", value: "questionnaire:req-42:step-1:npm" },
      ],
    );
    assert.deepEqual(extracted?.respond({ "req-42:step-1": "questionnaire:req-42:step-1:pnpm" }), {
      outcome: { outcome: "selected", optionId: "questionnaire:req-42:step-1:pnpm" },
    });
    assert.deepEqual(extracted?.respond({}), {
      outcome: { outcome: "selected", optionId: "questionnaire:req-42:step-1:cancel" },
    });

    // Ordinary tool approval with kind: "other" MUST NOT be hijacked.
    const ordinaryToolApproval: EffectAcpSchema.RequestPermissionRequest = {
      sessionId: "mvs_123",
      toolCall: {
        toolCallId: "tool-1",
        title: "Run MCP tool",
        kind: "other",
        status: "pending",
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    };
    assert.isUndefined(extractMcodePermissionQuestion(ordinaryToolApproval));
  });
});
