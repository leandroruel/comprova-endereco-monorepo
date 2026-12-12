/**
 * @generated SignedSource<<c1bd59e7be58ea06db80eb1b71b456b0>>
 * @lightSyntaxTransform
 */

/* tslint:disable */
/* eslint-disable */
// @ts-nocheck

import { ConcreteRequest } from 'relay-runtime';
export type AdminUsagePeriodInput = {
  periodEnd?: string | null | undefined;
  periodStart?: string | null | undefined;
};
export type AdminUsageQuery$variables = {
  period?: AdminUsagePeriodInput | null | undefined;
  tenantId: string;
};
export type AdminUsageQuery$data = {
  readonly adminUsage: {
    readonly billableUnits: number;
    readonly bySource: ReadonlyArray<{
      readonly eventCount: number;
      readonly source: string | null | undefined;
      readonly units: number;
    }>;
    readonly events: ReadonlyArray<{
      readonly billable: boolean;
      readonly eventId: string;
      readonly eventType: string;
      readonly kind: string;
      readonly occurredAt: string;
      readonly source: string | null | undefined;
      readonly units: number;
    }>;
    readonly hasUsageData: boolean;
    readonly history: ReadonlyArray<{
      readonly eventCount: number;
      readonly periodStart: string;
      readonly units: number;
    }>;
    readonly isHardLimitReached: boolean;
    readonly isSoftLimitReached: boolean;
    readonly monthlyQuota: number | null | undefined;
    readonly periodEnd: string;
    readonly periodStart: string;
    readonly remainingUnits: number | null | undefined;
    readonly softThresholdPercent: number;
    readonly totalEvents: number;
    readonly utilizationPercent: number | null | undefined;
  };
};
export type AdminUsageQuery = {
  response: AdminUsageQuery$data;
  variables: AdminUsageQuery$variables;
};

const node: ConcreteRequest = (function(){
var v0 = {
  "defaultValue": null,
  "kind": "LocalArgument",
  "name": "period"
},
v1 = {
  "defaultValue": null,
  "kind": "LocalArgument",
  "name": "tenantId"
},
v2 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "periodStart",
  "storageKey": null
},
v3 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "source",
  "storageKey": null
},
v4 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "units",
  "storageKey": null
},
v5 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "eventCount",
  "storageKey": null
},
v6 = [
  {
    "alias": null,
    "args": [
      {
        "kind": "Variable",
        "name": "period",
        "variableName": "period"
      },
      {
        "kind": "Variable",
        "name": "tenantId",
        "variableName": "tenantId"
      }
    ],
    "concreteType": "AdminUsage",
    "kind": "LinkedField",
    "name": "adminUsage",
    "plural": false,
    "selections": [
      (v2/*:: as any*/),
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "periodEnd",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "totalEvents",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "billableUnits",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "hasUsageData",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "monthlyQuota",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "softThresholdPercent",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "isSoftLimitReached",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "isHardLimitReached",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "remainingUnits",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "utilizationPercent",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "concreteType": "AdminUsageBySource",
        "kind": "LinkedField",
        "name": "bySource",
        "plural": true,
        "selections": [
          (v3/*:: as any*/),
          (v4/*:: as any*/),
          (v5/*:: as any*/)
        ],
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "concreteType": "AdminUsageHistory",
        "kind": "LinkedField",
        "name": "history",
        "plural": true,
        "selections": [
          (v2/*:: as any*/),
          (v4/*:: as any*/),
          (v5/*:: as any*/)
        ],
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "concreteType": "AdminUsageEvent",
        "kind": "LinkedField",
        "name": "events",
        "plural": true,
        "selections": [
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "eventId",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "occurredAt",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "eventType",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "kind",
            "storageKey": null
          },
          (v4/*:: as any*/),
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "billable",
            "storageKey": null
          },
          (v3/*:: as any*/)
        ],
        "storageKey": null
      }
    ],
    "storageKey": null
  }
];
return {
  "fragment": {
    "argumentDefinitions": [
      (v0/*:: as any*/),
      (v1/*:: as any*/)
    ],
    "kind": "Fragment",
    "metadata": null,
    "name": "AdminUsageQuery",
    "selections": (v6/*:: as any*/),
    "type": "Query",
    "abstractKey": null
  },
  "kind": "Request",
  "operation": {
    "argumentDefinitions": [
      (v1/*:: as any*/),
      (v0/*:: as any*/)
    ],
    "kind": "Operation",
    "name": "AdminUsageQuery",
    "selections": (v6/*:: as any*/)
  },
  "params": {
    "cacheID": "25054d07df658437dc4df45e633bf779",
    "id": null,
    "metadata": {},
    "name": "AdminUsageQuery",
    "operationKind": "query",
    "text": "query AdminUsageQuery(\n  $tenantId: ID!\n  $period: AdminUsagePeriodInput\n) {\n  adminUsage(tenantId: $tenantId, period: $period) {\n    periodStart\n    periodEnd\n    totalEvents\n    billableUnits\n    hasUsageData\n    monthlyQuota\n    softThresholdPercent\n    isSoftLimitReached\n    isHardLimitReached\n    remainingUnits\n    utilizationPercent\n    bySource {\n      source\n      units\n      eventCount\n    }\n    history {\n      periodStart\n      units\n      eventCount\n    }\n    events {\n      eventId\n      occurredAt\n      eventType\n      kind\n      units\n      billable\n      source\n    }\n  }\n}\n"
  }
};
})();

(node as any).hash = "6c61975cc0b12108e09d7d12d24bb6dc";

export default node;
