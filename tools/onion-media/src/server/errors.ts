import { Schema } from 'effect'

export class CatalogError extends Schema.TaggedError<CatalogError>()('CatalogError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export class IndexerError extends Schema.TaggedError<IndexerError>()('IndexerError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export class QbtError extends Schema.TaggedError<QbtError>()('QbtError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export class LibraryError extends Schema.TaggedError<LibraryError>()('LibraryError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export class MediaError extends Schema.TaggedError<MediaError>()('MediaError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export class BadRequestError extends Schema.TaggedError<BadRequestError>()('BadRequestError', {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
}) {}

export type AppApiError =
  | CatalogError
  | IndexerError
  | QbtError
  | LibraryError
  | MediaError
  | BadRequestError
