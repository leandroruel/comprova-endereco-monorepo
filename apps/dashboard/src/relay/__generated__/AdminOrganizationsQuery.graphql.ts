/**
 * @generated SignedSource<<82324b3118b802c40ab1ceb2d66909d7>>
 * @lightSyntaxTransform
 */

/* tslint:disable */
/* eslint-disable */
// @ts-nocheck

import { ConcreteRequest } from 'relay-runtime';
export type AdminOrganizationsFilter = {
  onboardingStatus?: string | null | undefined;
  page?: number | null | undefined;
  pageSize?: number | null | undefined;
  planId?: string | null | undefined;
  search?: string | null | undefined;
  status?: string | null | undefined;
  subscriptionStatus?: string | null | undefined;
};
export type AdminOrganizationsQuery$variables = {
  filter?: AdminOrganizationsFilter | null | undefined;
};
export type AdminOrganizationsQuery$data = {
  readonly adminOrganizations: {
    readonly organizations: ReadonlyArray<{
      readonly assignedPlan: {
        readonly id: string;
        readonly name: string;
        readonly slug: string;
      } | null | undefined;
      readonly createdAt: string;
      readonly currentPeriodEnd: string | null | undefined;
      readonly document: string | null | undefined;
      readonly legalName: string | null | undefined;
      readonly name: string;
      readonly onboardingStatus: string;
      readonly plan: {
        readonly id: string;
        readonly name: string;
        readonly slug: string;
      } | null | undefined;
      readonly status: string;
      readonly subscriptionStatus: string | null | undefined;
      readonly tenantId: string;
      readonly type: string;
      readonly usage: {
        readonly eventCount: number;
        readonly units: number;
      };
    }>;
    readonly page: number;
    readonly pageSize: number;
    readonly total: number;
  };
};
export type AdminOrganizationsQuery = {
  response: AdminOrganizationsQuery$data;
  variables: AdminOrganizationsQuery$variables;
};

const node: ConcreteRequest = (function(){
var v0 = [
  {
    "defaultValue": null,
    "kind": "LocalArgument",
    "name": "filter"
  }
],
v1 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "name",
  "storageKey": null
},
v2 = [
  {
    "alias": null,
    "args": null,
    "kind": "ScalarField",
    "name": "id",
    "storageKey": null
  },
  (v1/*:: as any*/),
  {
    "alias": null,
    "args": null,
    "kind": "ScalarField",
    "name": "slug",
    "storageKey": null
  }
],
v3 = [
  {
    "alias": null,
    "args": [
      {
        "kind": "Variable",
        "name": "filter",
        "variableName": "filter"
      }
    ],
    "concreteType": "AdminOrganizationsConnection",
    "kind": "LinkedField",
    "name": "adminOrganizations",
    "plural": false,
    "selections": [
      {
        "alias": null,
        "args": null,
        "concreteType": "AdminOrganizationListItem",
        "kind": "LinkedField",
        "name": "organizations",
        "plural": true,
        "selections": [
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "tenantId",
            "storageKey": null
          },
          (v1/*:: as any*/),
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "legalName",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "document",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "type",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "status",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "onboardingStatus",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "createdAt",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "concreteType": "AdminPlanRef",
            "kind": "LinkedField",
            "name": "plan",
            "plural": false,
            "selections": (v2/*:: as any*/),
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "concreteType": "AdminPlanRef",
            "kind": "LinkedField",
            "name": "assignedPlan",
            "plural": false,
            "selections": (v2/*:: as any*/),
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "subscriptionStatus",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "kind": "ScalarField",
            "name": "currentPeriodEnd",
            "storageKey": null
          },
          {
            "alias": null,
            "args": null,
            "concreteType": "AdminUsageSummary",
            "kind": "LinkedField",
            "name": "usage",
            "plural": false,
            "selections": [
              {
                "alias": null,
                "args": null,
                "kind": "ScalarField",
                "name": "units",
                "storageKey": null
              },
              {
                "alias": null,
                "args": null,
                "kind": "ScalarField",
                "name": "eventCount",
                "storageKey": null
              }
            ],
            "storageKey": null
          }
        ],
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "total",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "page",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "pageSize",
        "storageKey": null
      }
    ],
    "storageKey": null
  }
];
return {
  "fragment": {
    "argumentDefinitions": (v0/*:: as any*/),
    "kind": "Fragment",
    "metadata": null,
    "name": "AdminOrganizationsQuery",
    "selections": (v3/*:: as any*/),
    "type": "Query",
    "abstractKey": null
  },
  "kind": "Request",
  "operation": {
    "argumentDefinitions": (v0/*:: as any*/),
    "kind": "Operation",
    "name": "AdminOrganizationsQuery",
    "selections": (v3/*:: as any*/)
  },
  "params": {
    "cacheID": "ef15d89af86f3a9e71ed02d035fae48c",
    "id": null,
    "metadata": {},
    "name": "AdminOrganizationsQuery",
    "operationKind": "query",
    "text": "query AdminOrganizationsQuery(\n  $filter: AdminOrganizationsFilter\n) {\n  adminOrganizations(filter: $filter) {\n    organizations {\n      tenantId\n      name\n      legalName\n      document\n      type\n      status\n      onboardingStatus\n      createdAt\n      plan {\n        id\n        name\n        slug\n      }\n      assignedPlan {\n        id\n        name\n        slug\n      }\n      subscriptionStatus\n      currentPeriodEnd\n      usage {\n        units\n        eventCount\n      }\n    }\n    total\n    page\n    pageSize\n  }\n}\n"
  }
};
})();

(node as any).hash = "5cb07b6f911937d4cc025075086a30b2";

export default node;
