/**
 * @generated SignedSource<<28d9ad8ae048395bba4cf8562db837aa>>
 * @lightSyntaxTransform
 */

/* tslint:disable */
/* eslint-disable */
// @ts-nocheck

import { ConcreteRequest } from 'relay-runtime';
export type AdminBootstrapQuery$variables = Record<PropertyKey, never>;
export type AdminBootstrapQuery$data = {
  readonly me: {
    readonly email: string;
    readonly id: string;
    readonly name: string;
    readonly role: string;
  };
  readonly organizations: ReadonlyArray<{
    readonly burst: number;
    readonly createdAt: string;
    readonly dataRegion: string;
    readonly id: string;
    readonly monthlyQuota: number | null | undefined;
    readonly name: string;
    readonly onboardingStatus: string;
    readonly onboardingStep: string;
    readonly onboardingUpdatedAt: string | null | undefined;
    readonly rateLimitRps: number;
    readonly role: string | null | undefined;
    readonly status: string;
    readonly termsAcceptedAt: string | null | undefined;
    readonly termsAcceptedBy: string | null | undefined;
    readonly termsVersion: string | null | undefined;
    readonly type: string;
    readonly websiteUrl: string | null | undefined;
  }>;
  readonly termsVersion: {
    readonly approved: boolean;
    readonly documentHash: string | null | undefined;
    readonly version: string | null | undefined;
  };
};
export type AdminBootstrapQuery = {
  response: AdminBootstrapQuery$data;
  variables: AdminBootstrapQuery$variables;
};

const node: ConcreteRequest = (function(){
var v0 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "id",
  "storageKey": null
},
v1 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "name",
  "storageKey": null
},
v2 = {
  "alias": null,
  "args": null,
  "kind": "ScalarField",
  "name": "role",
  "storageKey": null
},
v3 = [
  {
    "alias": null,
    "args": null,
    "concreteType": "Me",
    "kind": "LinkedField",
    "name": "me",
    "plural": false,
    "selections": [
      (v0/*:: as any*/),
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "email",
        "storageKey": null
      },
      (v1/*:: as any*/),
      (v2/*:: as any*/)
    ],
    "storageKey": null
  },
  {
    "alias": null,
    "args": null,
    "concreteType": "TermsInfo",
    "kind": "LinkedField",
    "name": "termsVersion",
    "plural": false,
    "selections": [
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "version",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "approved",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "documentHash",
        "storageKey": null
      }
    ],
    "storageKey": null
  },
  {
    "alias": null,
    "args": null,
    "concreteType": "Organization",
    "kind": "LinkedField",
    "name": "organizations",
    "plural": true,
    "selections": [
      (v0/*:: as any*/),
      (v1/*:: as any*/),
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
        "name": "websiteUrl",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "onboardingStep",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "onboardingUpdatedAt",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "termsAcceptedAt",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "termsAcceptedBy",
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
        "name": "dataRegion",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "rateLimitRps",
        "storageKey": null
      },
      {
        "alias": null,
        "args": null,
        "kind": "ScalarField",
        "name": "burst",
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
        "name": "createdAt",
        "storageKey": null
      },
      (v2/*:: as any*/)
    ],
    "storageKey": null
  }
];
return {
  "fragment": {
    "argumentDefinitions": [],
    "kind": "Fragment",
    "metadata": null,
    "name": "AdminBootstrapQuery",
    "selections": (v3/*:: as any*/),
    "type": "Query",
    "abstractKey": null
  },
  "kind": "Request",
  "operation": {
    "argumentDefinitions": [],
    "kind": "Operation",
    "name": "AdminBootstrapQuery",
    "selections": (v3/*:: as any*/)
  },
  "params": {
    "cacheID": "f6d1628e3a552ec70ece926882e8a160",
    "id": null,
    "metadata": {},
    "name": "AdminBootstrapQuery",
    "operationKind": "query",
    "text": "query AdminBootstrapQuery {\n  me {\n    id\n    email\n    name\n    role\n  }\n  termsVersion {\n    version\n    approved\n    documentHash\n  }\n  organizations {\n    id\n    name\n    type\n    status\n    onboardingStatus\n    websiteUrl\n    onboardingStep\n    onboardingUpdatedAt\n    termsAcceptedAt\n    termsAcceptedBy\n    termsVersion\n    dataRegion\n    rateLimitRps\n    burst\n    monthlyQuota\n    createdAt\n    role\n  }\n}\n"
  }
};
})();

(node as any).hash = "4c3c1c16168ba26eac3bdaeb191c4f7e";

export default node;
