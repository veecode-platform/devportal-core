import { createApp } from "@backstage/frontend-defaults";
import {
  createFrontendModule,
  createFrontendPlugin,
  PageBlueprint,
  PageLayout,
} from "@backstage/frontend-plugin-api";
import {
  SignInPageBlueprint,
  SwappableComponentBlueprint,
} from "@backstage/plugin-app-react";
import { ContentHeader, UserIdentity } from "@backstage/core-components";
import { ConfigReader } from "@backstage/config";
import {
  act,
  configure,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useEffect } from "react";
import { Link } from "react-router-dom";

import { documentTitleModule } from ".";

// The first render loads the whole app, which takes long on a busy machine.
jest.setTimeout(120_000);
configure({ asyncUtilTimeout: 30_000 });

const page = (
  name: string,
  title: string,
  element: JSX.Element,
  noHeader = false,
) =>
  PageBlueprint.make({
    name,
    params: { path: `/${name}`, title, noHeader, loader: async () => element },
  });

const plugin = createFrontendPlugin({
  pluginId: "test",
  extensions: [
    page("docs", "Docs", <Link to="/plain">go to plain</Link>),
    page("plain", "Plain", <p>plain content</p>, true),
    page("tabbed", "Tabbed", <ContentHeader title="Info" />),
  ],
});

// What the app-defaults dynamic plugin does.
const otherLayout = createFrontendModule({
  pluginId: "app",
  extensions: [
    SwappableComponentBlueprint.make({
      name: "core-page-layout",
      params: (define) =>
        define({
          component: PageLayout,
          loader: () => (props) => (
            <section aria-label="other layout">{props.children}</section>
          ),
        }),
    }),
  ],
});

const signedIn = createFrontendModule({
  pluginId: "app",
  extensions: [
    SignInPageBlueprint.make({
      params: {
        loader: async () =>
          function SignedIn({ onSignInSuccess }) {
            useEffect(
              () => onSignInSuccess(UserIdentity.createGuest()),
              [onSignInSuccess],
            );
            return null;
          },
      },
    }),
  ],
});

const open = async (path: string) => {
  window.history.pushState({}, "", path);
  const app = createApp({
    features: [documentTitleModule, plugin, otherLayout, signedIn],
    advanced: {
      configLoader: async () => ({
        config: new ConfigReader({
          app: { title: "My Portal", baseUrl: "http://localhost" },
          backend: { baseUrl: "http://localhost:7007" },
        }),
      }),
    },
  });
  render(app.createRoot());
};

describe("document title", () => {
  it("has the page name, keeps a replaced layout, and follows navigation", async () => {
    await open("/docs");
    const link = await screen.findByText("go to plain");
    expect(screen.getByLabelText("other layout")).toContainElement(link);
    await waitFor(() => expect(document.title).toBe("Docs | My Portal"));

    act(() => link.click());
    await screen.findByText("plain content");
    await waitFor(() => expect(document.title).toBe("Plain | My Portal"));
  });

  it("keeps the title that the page sets, between the page and the app", async () => {
    await open("/tabbed");
    await waitFor(() =>
      expect(document.title).toBe("Tabbed | Info | My Portal"),
    );
  });
});
