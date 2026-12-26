/**
 * Declarative Tool Abstraction — KDM v4.0.0
 * =========================================
 * Base declarative tool interfaces, parameter schema validation with Zod,
 * safety classification, and conversion to @google/genai FunctionDeclaration.
 */

import { z } from 'zod';
import { Type, type FunctionDeclaration, type Schema } from '@google/genai';

export type ToolSafetyLevel = 'read_only' | 'mutating';
export type ToolRiskLevel = 'low' | 'medium' | 'high';

export interface ToolExecutionContext {
  signal?: AbortSignal;
  dryRun?: boolean;
  namespace?: string;
  approveMutation?: (name: string, input: unknown) => Promise<boolean>;
  auditTrail?: any;
  [key: string]: unknown;
}

export interface DeclarativeToolDefinition<TInput = any, TOutput = any> {
  name: string;
  description: string;
  safetyLevel?: ToolSafetyLevel;
  safety?: ToolSafetyLevel; // Harness compatibility
  riskLevel?: ToolRiskLevel;
  schema?: z.ZodType<TInput>;
  parameters?: z.ZodType<TInput>; // Harness compatibility
  execute: (input: TInput, context?: ToolExecutionContext) => Promise<TOutput>;
}

/**
 * Converts a Zod schema into a @google/genai OpenAPI 3.03 Schema object.
 */
export function zodToGenAiSchema(schema: z.ZodTypeAny): Schema {
  const value = schemaForType(schema);
  return schema.description ? { ...value, description: schema.description } : value;
}

function schemaForType(schema: z.ZodTypeAny): Schema {
  if (schema instanceof z.ZodOptional) return zodToGenAiSchema(schema.unwrap() as z.ZodTypeAny);
  if (schema instanceof z.ZodNullable) return { ...zodToGenAiSchema(schema.unwrap() as z.ZodTypeAny), nullable: true };
  if (schema instanceof z.ZodDefault) return defaultSchema(schema);
  if (schema instanceof z.ZodPipe) {
    const inner = schema.in instanceof z.ZodTransform ? schema.out : schema.in;
    return zodToGenAiSchema(inner as z.ZodTypeAny);
  }
  return schemaForValue(schema);
}

function defaultSchema(schema: z.ZodDefault): Schema {
  const inner = zodToGenAiSchema(schema.unwrap() as z.ZodTypeAny);
  try {
    return { ...inner, default: schema.def.defaultValue };
  } catch {
    return inner;
  }
}

function enumSchema(values: readonly (string | number)[]): Schema {
  const stringValues = values.filter((v): v is string => typeof v === 'string');
  const numberValues = values.filter((v): v is number => typeof v === 'number');
  if (stringValues.length > 0 && numberValues.length === 0) {
    return { type: Type.STRING, enum: stringValues };
  }
  if (numberValues.length > 0 && stringValues.length === 0) {
    const type = numberValues.every(Number.isInteger) ? Type.INTEGER : Type.NUMBER;
    return { type, format: 'enum', enum: numberValues.map(String) };
  }
  throw new Error('Unsupported native enum schema: mixed or empty enum values');
}

function schemaForValue(schema: z.ZodTypeAny): Schema {
  if (schema instanceof z.ZodObject) return objectSchema(schema.shape);
  if (schema instanceof z.ZodArray) return { type: Type.ARRAY, items: zodToGenAiSchema(schema.element as z.ZodTypeAny) };
  if (schema instanceof z.ZodNumber) return { type: schema.isInt ? Type.INTEGER : Type.NUMBER };
  if (schema instanceof z.ZodBoolean) return { type: Type.BOOLEAN };
  if (schema instanceof z.ZodEnum) return enumSchema(schema.options);
  return { type: Type.STRING };
}

function objectSchema(shape: z.ZodRawShape): Schema {
  const fields = Object.entries(shape);
  const properties = Object.fromEntries(fields.map(([name, field]) => [name, zodToGenAiSchema(field as z.ZodTypeAny)]));
  const required = fields.filter(([, field]) => requiresInput(field as z.ZodTypeAny)).map(([name]) => name);
  return { type: Type.OBJECT, properties, ...(required.length ? { required } : {}) };
}

function requiresInput(schema: z.ZodTypeAny): boolean {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) return false;
  if (schema instanceof z.ZodNullable) return requiresInput(schema.unwrap() as z.ZodTypeAny);
  if (schema instanceof z.ZodPipe) {
    const inner = schema.in instanceof z.ZodTransform ? schema.out : schema.in;
    return requiresInput(inner as z.ZodTypeAny);
  }
  return true;
}

/**
 * Base abstract class for declarative tools.
 */
export abstract class BaseDeclarativeTool<TInput = any, TOutput = any> {
  abstract readonly name: string;
  abstract readonly description: string;
  readonly safetyLevel: ToolSafetyLevel = 'read_only';
  readonly riskLevel: ToolRiskLevel = 'low';
  abstract readonly schema: z.ZodType<TInput>;

  /** Getter alias for harness compatibility */
  get safety(): ToolSafetyLevel {
    return this.safetyLevel;
  }

  /** Getter alias for harness compatibility */
  get parameters(): z.ZodType<TInput> {
    return this.schema;
  }

  abstract execute(input: TInput, context?: ToolExecutionContext): Promise<TOutput>;

  /**
   * Validates raw input arguments against the tool's Zod schema.
   */
  validate(rawArgs: unknown): TInput {
    return this.schema.parse(rawArgs);
  }

  /**
   * Converts the tool's parameter schema to @google/genai FunctionDeclaration format.
   */
  toGeminiToolDeclaration(): FunctionDeclaration {
    return {
      name: this.name,
      description: this.description,
      parameters: zodToGenAiSchema(this.schema),
    };
  }
}

/**
 * Concrete DeclarativeTool implementation supporting object-based initialization.
 */
export class DeclarativeTool<TInput = any, TOutput = any> extends BaseDeclarativeTool<TInput, TOutput> {
  readonly name: string;
  readonly description: string;
  readonly safetyLevel: ToolSafetyLevel;
  readonly riskLevel: ToolRiskLevel;
  readonly schema: z.ZodType<TInput>;
  private readonly executeFn: (input: TInput, context?: ToolExecutionContext) => Promise<TOutput>;

  constructor(def: DeclarativeToolDefinition<TInput, TOutput>) {
    super();
    this.name = def.name;
    this.description = def.description;
    this.safetyLevel = def.safetyLevel ?? def.safety ?? 'read_only';
    this.riskLevel = def.riskLevel ?? (this.safetyLevel === 'mutating' ? 'high' : 'low');
    const s = def.schema ?? def.parameters;
    if (!s) {
      throw new Error(`Tool '${def.name}' must have a schema or parameters defined.`);
    }
    this.schema = s;
    this.executeFn = def.execute;
  }

  execute(input: TInput, context?: ToolExecutionContext): Promise<TOutput> {
    return this.executeFn(input, context);
  }
}

/**
 * Convenience factory function to create a DeclarativeTool.
 */
export function createDeclarativeTool<TInput = any, TOutput = any>(
  def: DeclarativeToolDefinition<TInput, TOutput>
): DeclarativeTool<TInput, TOutput> {
  return new DeclarativeTool(def);
}
