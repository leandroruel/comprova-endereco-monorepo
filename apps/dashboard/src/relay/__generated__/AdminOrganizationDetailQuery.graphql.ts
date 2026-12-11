/**
 * @generated SignedSource<<16315450cf6fe4cc0a2379add51ee984>>
 * @lightSyntaxTransform
 */

/* tslint:disable */
/* eslint-disable */
// @ts-nocheck

import { ConcreteRequest } from 'relay-runtime';
export type AdminOrganizationDetailQuery$variables = {
  tenantId: string;
};
export type AdminOrganizationDetailQuery$data = {
  readonly adminOrganization: {
    readonly burst: number;
    readonly createdAt: string;
    readonly dataRegion: string;
    readonly document: string | null | undefined;
    readonly invitations: ReadonlyArray<{
      readonly createdAt: string;
      readonly email: string;
      readonly expiresAt: string;
      readonly organizationInvitationId: string;
      readonly role: string;
    }>;
    readonly legalName: string | null | undefined;
    readonly members: ReadonlyArray<{
      readonly invitedBy: string | null | undefined;
      readonly joinedAt: string;
      readonly organizationMemberId: string;
      readonly role: string;
      readonly userEmail: string;
      readonly userId: string;
      readonly userName: string;
    }>;
    readonly monthlyQuota: number | null | undefined;
    readonly name: string;
    readonly onboardingStatus: string;
    readonly onboardingStep: string;
    readonly onboardingUpdatedAt: string | null | undefined;
    readonly planAssignment: {
      readonly agreedPriceMicros: number;
      readonly assignmentId: string;
      readonly currency: string;
      readonly description: string | null | undefined;
      readonly includedCredentials: number;
      readonly includedValidations: number;
      readonly interval: string;
      readonly intervalCount: number;
      readonly name: string;
      readonly planId: string;
      readonly services: ReadonlyArray<{
        readonly enabled: boolean;
        readonly includedQuantity: number | null | undefined;
        readonly maxUsage: number | null | undefined;
        readonly name: string;
        readonly serviceId: string;
        readonly slug: string;
      }>;
      readonly slug: string;
      readonly startedAt: string;
      readonly trialPeriodDays: number | null | undefined;
    } | null | undefined;
    readonly rateLimitRps: number;
    readonly status: string;
    readonly subscription: {
      readonly status: string;
    } | null | undefined;
    readonly tenantId: string;
    readonly termsAcceptedAt: string | null | undefined;
    readonly termsAcceptedBy: string | null | undefined;
    readonly termsDocumentHash: string | null | undefined;
    readonly termsVersion: string | null | undefined;
    readonly type: string;
    readonly usage: {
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
    readonly wallet: {
      readonly balanceMicros: number;
      readonly currency: string;
      readonly financialAmbiguous: number | null | undefined;
      readonly pendingMicros: number;
    } | null | undefined;
    readonly websiteUrl: string | null | undefined;
  } | null | undefined;
};
export type AdminOrganizationDetailQuery = {
  response: AdminOrganizationDetailQuery$data;
  variables: AdminOrganizationDetailQuery$variables;
};

const node: ConcreteRequest = (function(){
var v0 = [
  {
    "defaultValue": null,
    "kind": "LocalArgument",
    "name": "tenantId"
  }
],
v1 = [
  {
    "kind": "Variable",
    "name": "tenantId",
    "variableName": "tenantId"
  }
],
v2 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "tenantId",
  "storageKey": null
},
v3 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "name",
  "storageKey": null
},
v4 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "legalName",
  "storageKey": null
},
v5 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "document",
  "storageKey": null
},
v6 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "type",
  "storageKey": null
},
v7 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "status",
  "storageKey": null
},
v8 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "onboardingStatus",
  "storageKey": null
},
v9 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "websiteUrl",
  "storageKey": null
},
v10 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "onboardingStep",
  "storageKey": null
},
v11 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "onboardingUpdatedAt",
  "storageKey": null
},
v12 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "termsAcceptedAt",
  "storageKey": null
},
v13 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "termsAcceptedBy",
  "storageKey": null
},
v14 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "termsVersion",
  "storageKey": null
},
v15 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "termsDocumentHash",
  "storageKey": null
},
v16 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "dataRegion",
  "storageKey": null
},
v17 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "rateLimitRps",
  "storageKey": null
},
v18 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "burst",
  "storageKey": null
},
v19 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "monthlyQuota",
  "storageKey": null
},
v20 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "createdAt",
  "storageKey": null
},
v21 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "role",
  "storageKey": null
},
v22 = {
  "alias": null,
  "args": null,
  "concreteType": "AdminOrganizationMember",
  "kind": "LinkedField",
  "name": "members",
  "plural": true,
  "selections": [
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "organizationMemberId",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "userId",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "userName",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "userEmail",
      "storageKey": null
    },
    (v21/*:: as any*/),
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "joinedAt",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "invitedBy",
      "storageKey": null
    }
  ],
  "storageKey": null
},
v23 = {
  "alias": null,
  "args": null,
  "concreteType": "AdminOrganizationInvitation",
  "kind": "LinkedField",
  "name": "invitations",
  "plural": true,
  "selections": [
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "organizationInvitationId",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "email",
      "storageKey": null
    },
    (v21/*:: as any*/),
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "expiresAt",
      "storageKey": null
    },
    (v20/*:: as any*/)
  ],
  "storageKey": null
},
v24 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "assignmentId",
  "storageKey": null
},
v25 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "planId",
  "storageKey": null
},
v26 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "slug",
  "storageKey": null
},
v27 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "description",
  "storageKey": null
},
v28 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "agreedPriceMicros",
  "storageKey": null
},
v29 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "currency",
  "storageKey": null
},
v30 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "interval",
  "storageKey": null
},
v31 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "intervalCount",
  "storageKey": null
},
v32 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "trialPeriodDays",
  "storageKey": null
},
v33 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "includedValidations",
  "storageKey": null
},
v34 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "includedCredentials",
  "storageKey": null
},
v35 = {
  "alias": null,
  "args": null,
  "concreteType": "PlanService",
  "kind": "LinkedField",
  "name": "services",
  "plural": true,
  "selections": [
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "serviceId",
      "storageKey": null
    },
    (v3/*:: as any*/),
    (v26/*:: as any*/),
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "enabled",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "includedQuantity",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "maxUsage",
      "storageKey": null
    }
  ],
  "storageKey": null
},
v36 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "startedAt",
  "storageKey": null
},
v37 = {
  "alias": null,
  "args": null,
  "concreteType": "OrganizationSubscription",
  "kind": "LinkedField",
  "name": "subscription",
  "plural": false,
  "selections": [
    (v7/*:: as any*/)
  ],
  "storageKey": null
},
v38 = {
  "alias": null,
  "args": null,
  "concreteType": "AdminWalletOverview",
  "kind": "LinkedField",
  "name": "wallet",
  "plural": false,
  "selections": [
    (v29/*:: as any*/),
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "balanceMicros",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "pendingMicros",
      "storageKey": null
    },
    {
      "alias": null,
      "args": null,
      "kind": "ScalarField",
      "name": "financialAmbiguous",
      "storageKey": null
    }
  ],
  "storageKey": null
},
v39 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "periodStart",
  "storageKey": null
},
v40 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "source",
  "storageKey": null
},
v41 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "units",
  "storageKey": null
},
v42 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "eventCount",
  "storageKey": null
},
v43 = {
  "alias": null,
  "args": null,
  "concreteType": "AdminUsage",
  "kind": "LinkedField",
  "name": "usage",
  "plural": false,
  "selections": [
    (v39/*:: as any*/),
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
    (v19/*:: as any*/),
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
        (v40/*:: as any*/),
        (v41/*:: as any*/),
        (v42/*:: as any*/)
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
        (v39/*:: as any*/),
        (v41/*:: as any*/),
        (v42/*:: as any*/)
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
        (v41/*:: as any*/),
        {
          "alias": null,
          "args": null,
          "kind": "ScalarField",
          "name": "billable",
          "storageKey": null
        },
        (v40/*:: as any*/)
      ],
      "storageKey": null
    }
  ],
  "storageKey": null
};
return {
  "fragment": {
    "argumentDefinitions": (v0/*:: as any*/),
    "kind": "Fragment",
    "metadata": null,
    "name": "AdminOrganizationDetailQuery",
    "selections": [
      {
        "alias": null,
        "args": (v1/*:: as any*/),
        "concreteType": "AdminOrganizationDetail",
        "kind": "LinkedField",
        "name": "adminOrganization",
        "plural": false,
        "selections": [
          (v2/*:: as any*/),
          (v3/*:: as any*/),
          (v4/*:: as any*/),
          (v5/*:: as any*/),
          (v6/*:: as any*/),
          (v7/*:: as any*/),
          (v8/*:: as any*/),
          (v9/*:: as any*/),
          (v10/*:: as any*/),
          (v11/*:: as any*/),
          (v12/*:: as any*/),
          (v13/*:: as any*/),
          (v14/*:: as any*/),
          (v15/*:: as any*/),
          (v16/*:: as any*/),
          (v17/*:: as any*/),
          (v18/*:: as any*/),
          (v19/*:: as any*/),
          (v20/*:: as any*/),
          (v22/*:: as any*/),
          (v23/*:: as any*/),
          {
            "alias": null,
            "args": null,
            "concreteType": "PlanAssignment",
            "kind": "LinkedField",
            "name": "planAssignment",
            "plural": false,
            "selections": [
              (v24/*:: as any*/),
              (v25/*:: as any*/),
              (v3/*:: as any*/),
              (v26/*:: as any*/),
              (v27/*:: as any*/),
              (v28/*:: as any*/),
              (v29/*:: as any*/),
              (v30/*:: as any*/),
              (v31/*:: as any*/),
              (v32/*:: as any*/),
              (v33/*:: as any*/),
              (v34/*:: as any*/),
              (v35/*:: as any*/),
              (v36/*:: as any*/)
            ],
            "storageKey": null
          },
          (v37/*:: as any*/),
          (v38/*:: as any*/),
          (v43/*:: as any*/)
        ],
        "storageKey": null
      }
    ],
    "type": "Query",
    "abstractKey": null
  },
  "kind": "Request",
  "operation": {
    "argumentDefinitions": (v0/*:: as any*/),
    "kind": "Operation",
    "name": "AdminOrganizationDetailQuery",
    "selections": [
      {
        "alias": null,
        "args": (v1/*:: as any*/),
        "concreteType": "AdminOrganizationDetail",
        "kind": "LinkedField",
        "name": "adminOrganization",
        "plural": false,
        "selections": [
          (v2/*:: as any*/),
          (v3/*:: as any*/),
          (v4/*:: as any*/),
          (v5/*:: as any*/),
          (v6/*:: as any*/),
          (v7/*:: as any*/),
          (v8/*:: as any*/),
          (v9/*:: as any*/),
          (v10/*:: as any*/),
          (v11/*:: as any*/),
          (v12/*:: as any*/),
          (v13/*:: as any*/),
          (v14/*:: as any*/),
          (v15/*:: as any*/),
          (v16/*:: as any*/),
          (v17/*:: as any*/),
          (v18/*:: as any*/),
          (v19/*:: as any*/),
          (v20/*:: as any*/),
          (v22/*:: as any*/),
          (v23/*:: as any*/),
          {
            "alias": null,
            "args": null,
            "concreteType": "PlanAssignment",
            "kind": "LinkedField",
            "name": "planAssignment",
            "plural": false,
            "selections": [
              (v24/*:: as any*/),
              (v25/*:: as any*/),
              (v3/*:: as any*/),
              (v26/*:: as any*/),
              (v27/*:: as any*/),
              (v28/*:: as any*/),
              (v29/*:: as any*/),
              (v30/*:: as any*/),
              (v31/*:: as any*/),
              (v32/*:: as any*/),
              (v33/*:: as any*/),
              (v34/*:: as any*/),
              (v35/*:: as any*/),
              (v36/*:: as any*/),
              {
                "alias": null,
                "args": null,
                "kind": "ScalarField",
                "name": "id",
                "storageKey": null
              }
            ],
            "storageKey": null
          },
          (v37/*:: as any*/),
          (v38/*:: as any*/),
          (v43/*:: as any*/)
        ],
        "storageKey": null
      }
    ]
  },
  "params": {
    "cacheID": "36e99ead0ee29497284f76c4023fca98",
    "id": null,
    "metadata": {},
    "name": "AdminOrganizationDetailQuery",
    "operationKind": "query",
    "text": "query AdminOrganizationDetailQuery(\n  $tenantId: ID!\n) {\n  adminOrganization(tenantId: $tenantId) {\n    tenantId\n    name\n    legalName\n    document\n    type\n    status\n    onboardingStatus\n    websiteUrl\n    onboardingStep\n    onboardingUpdatedAt\n    termsAcceptedAt\n    termsAcceptedBy\n    termsVersion\n    termsDocumentHash\n    dataRegion\n    rateLimitRps\n    burst\n    monthlyQuota\n    createdAt\n    members {\n      organizationMemberId\n      userId\n      userName\n      userEmail\n      role\n      joinedAt\n      invitedBy\n    }\n    invitations {\n      organizationInvitationId\n      email\n      role\n      expiresAt\n      createdAt\n    }\n    planAssignment {\n      assignmentId\n      planId\n      name\n      slug\n      description\n      agreedPriceMicros\n      currency\n      interval\n      intervalCount\n      trialPeriodDays\n      includedValidations\n      includedCredentials\n      services {\n        serviceId\n        name\n        slug\n        enabled\n        includedQuantity\n        maxUsage\n      }\n      startedAt\n      id\n    }\n    subscription {\n      status\n    }\n    wallet {\n      currency\n      balanceMicros\n      pendingMicros\n      financialAmbiguous\n    }\n    usage {\n      periodStart\n      periodEnd\n      totalEvents\n      billableUnits\n      hasUsageData\n      monthlyQuota\n      softThresholdPercent\n      isSoftLimitReached\n      isHardLimitReached\n      remainingUnits\n      utilizationPercent\n      bySource {\n        source\n        units\n        eventCount\n      }\n      history {\n        periodStart\n        units\n        eventCount\n      }\n      events {\n        eventId\n        occurredAt\n        eventType\n        kind\n        units\n        billable\n        source\n      }\n    }\n  }\n}\n"
  }
};
})();

(node as any).hash = "412ad3accb6ba180ebcf97ba2bfe682d";

export default node;
