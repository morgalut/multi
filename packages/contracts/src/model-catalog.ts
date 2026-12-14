import { z } from "zod";
import { Uuid } from "./entities.js";
import { ModelConnection, ModelInfo, ModelRef } from "./models.js";
export const MODEL_CATALOG_PROTOCOL_VERSION = 12 as const;
const Revision=z.string().regex(/^[a-f0-9]{64}$/);
export const ModelCatalogRuntimeMethods = {
  "models.catalogPage": {
    params:z.strictObject({connectionId:Uuid.nullable(),after:ModelRef.nullable(),revision:Revision.nullable()}),
    result:z.strictObject({items:z.array(ModelInfo).max(16),next:ModelRef.nullable(),revision:Revision}),
  },
  "models.connectionsPage": {
    params:z.strictObject({after:Uuid.nullable(),revision:Revision.nullable()}),
    result:z.strictObject({items:z.array(ModelConnection).max(4),next:Uuid.nullable(),revision:Revision}),
  },
} as const;
