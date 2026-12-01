import * as Schema from "effect/Schema"

/** How the model classified a customer message. */
export const Category = Schema.Literals(["tour_question", "chitchat", "needs_guide", "emergency"])
export type Category = typeof Category.Type

/** The model's structured answer. Anything that doesn't match this shape is rejected. */
export const Decision = Schema.Struct({
  category: Category,
  reply: Schema.String,
  /** One emoji to react to the customer's message with, if it fits. */
  reaction: Schema.optionalKey(Schema.String),
})
export type Decision = typeof Decision.Type

export const decodeDecisionJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Decision))

/**
 * Workers AI chat models answer in one of two shapes depending on the model:
 * the classic `{ response }` or the OpenAI-style `{ choices: [{ message: { content } }] }`.
 */
export const ModelOutput = Schema.Union([
  Schema.Struct({ response: Schema.String }),
  Schema.Struct({
    choices: Schema.NonEmptyArray(Schema.Struct({ message: Schema.Struct({ content: Schema.String }) })),
  }),
])
export type ModelOutput = typeof ModelOutput.Type

export const decodeModelOutput = Schema.decodeUnknownEffect(ModelOutput)

export const modelOutputText = (output: ModelOutput): string =>
  "response" in output ? output.response : output.choices[0].message.content
