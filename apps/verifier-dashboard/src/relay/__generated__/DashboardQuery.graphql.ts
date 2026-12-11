/**
 * @generated SignedSource<<d4ff27bc37ac58ce9ed0324ab07e49ec>>
 * @lightSyntaxTransform
 */

/* tslint:disable */
/* eslint-disable */
// @ts-nocheck

import { ConcreteRequest } from 'relay-runtime';
export type DashboardQuery$variables = {
  tenantId: string;
};
export type DashboardQuery$data = {
  readonly apiKeys: ReadonlyArray<{
    readonly apiKeyId: string;
    readonly createdAt: string;
    readonly id: string;
    readonly keyPrefix: string;
    readonly keyType: string;
    readonly lastUsedAt: string | null | undefined;
    readonly scopes: ReadonlyArray<string>;
  }>;
  readonly organization: {
    readonly id: string;
    readonly name: string;
    readonly onboardingStatus: string;
    readonly termsAcceptedAt: string | null | undefined;
    readonly termsVersion: string | null | undefined;
  } | null | undefined;
  readonly organizationMembers: ReadonlyArray<{
    readonly id: string;
    readonly joinedAt: string;
    readonly organizationMemberId: string;
    readonly role: string;
    readonly userEmail: string;
    readonly userId: string;
    readonly userName: string;
  }>;
};
export type DashboardQuery = {
  response: DashboardQuery$data;
  variables: DashboardQuery$variables;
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
  "name": "id",
  "storageKey": null
},
v3 = [
  {
    "alias": null,
    "args": (v1/*:: as any*/),
    "concreteType": "Organization",
    "kind": "LinkedField",
    "name": "organization",
    "plural": false,
    "selections": [
      (v2/*:: as any*/),
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "name",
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
        "name": "termsVersion",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "termsAcceptedAt",
        "storageKey": null
      }
    ],
    "storageKey": null
  },
  {
    "alias": null,
    "args": (v1/*:: as any*/),
    "concreteType": "OrganizationMember",
    "kind": "LinkedField",
    "name": "organizationMembers",
    "plural": true,
    "selections": [
      (v2/*:: as any*/),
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
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "role",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "joinedAt",
        "storageKey": null
      }
    ],
    "storageKey": null
  },
  {
    "alias": null,
    "args": (v1/*:: as any*/),
    "concreteType": "ApiKey",
    "kind": "LinkedField",
    "name": "apiKeys",
    "plural": true,
    "selections": [
      (v2/*:: as any*/),
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "apiKeyId",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "keyPrefix",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "keyType",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "scopes",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "lastUsedAt",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "createdAt",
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
    "name": "DashboardQuery",
    "selections": (v3/*:: as any*/),
    "type": "Query",
    "abstractKey": null
  },
  "kind": "Request",
  "operation": {
    "argumentDefinitions": (v0/*:: as any*/),
    "kind": "Operation",
    "name": "DashboardQuery",
    "selections": (v3/*:: as any*/)
  },
  "params": {
    "cacheID": "1368322c7d805e064509cf10a9624a73",
    "id": null,
    "metadata": {},
    "name": "DashboardQuery",
    "operationKind": "query",
    "text": "query DashboardQuery(\n  $tenantId: ID!\n) {\n  organization(tenantId: $tenantId) {\n    id\n    name\n    onboardingStatus\n    termsVersion\n    termsAcceptedAt\n  }\n  organizationMembers(tenantId: $tenantId) {\n    id\n    organizationMemberId\n    userId\n    userName\n    userEmail\n    role\n    joinedAt\n  }\n  apiKeys(tenantId: $tenantId) {\n    id\n    apiKeyId\n    keyPrefix\n    keyType\n    scopes\n    lastUsedAt\n    createdAt\n  }\n}\n"
  }
};
})();

(node as any).hash = "47f4fe7cf1430645d6c5ae0567c91410";

export default node;
