import type { ComponentProps, ComponentType } from "react";
import { Helmet } from "react-helmet";

import {
  ApiBlueprint,
  configApiRef,
  createApiFactory,
  createFrontendModule,
  PageLayout,
  type SwappableComponentsApi,
  swappableComponentsApiRef,
  useApi,
} from "@backstage/frontend-plugin-api";
import appPlugin from "@backstage/plugin-app";

type PageLayoutProps = ComponentProps<typeof PageLayout>;

/**
 * Puts the page name in the browser tab, as "Page | App", which the `Header` of
 * the old frontend system did and `PageLayout` does not. Titles that the page
 * sets itself (an entity, a tab) are deeper in the tree, so they still win.
 */
export function withDocumentTitle(
  Layout: ComponentType<PageLayoutProps>,
): (props: PageLayoutProps) => JSX.Element {
  return function PageLayoutWithDocumentTitle(props) {
    const app =
      useApi(configApiRef).getOptionalString("app.title") ?? "Backstage";
    const page = props.title ? `${props.title} | ` : "";
    return (
      <>
        <Helmet
          titleTemplate={`${page}%s | ${app}`}
          defaultTitle={`${page}${app}`}
        />
        <Layout {...props} />
      </>
    );
  };
}

/**
 * Wraps the page layout where the app looks it up, and not by overriding
 * `component:app/core-page-layout`: the app-defaults dynamic plugin replaces
 * that extension with its localized layout, and only one of the two would run.
 */
export function addDocumentTitle(
  api: SwappableComponentsApi,
): SwappableComponentsApi {
  // The app asks again on each render, and a new component would remount the page.
  const pageLayout = withDocumentTitle(api.getComponent(PageLayout.ref));
  return {
    getComponent: ((ref) =>
      ref.id === PageLayout.ref.id
        ? pageLayout
        : api.getComponent(ref)) as SwappableComponentsApi["getComponent"],
  };
}

const swappableComponentsApi = appPlugin
  .getExtension("api:app/swappable-components")
  .override({
    factory(originalFactory) {
      const { deps, factory } = originalFactory().get(
        ApiBlueprint.dataRefs.factory,
      );
      return [
        ApiBlueprint.dataRefs.factory(
          createApiFactory({
            api: swappableComponentsApiRef,
            deps,
            factory: (resolved) =>
              addDocumentTitle(factory(resolved) as SwappableComponentsApi),
          }),
        ),
      ];
    },
  });

export const documentTitleModule = createFrontendModule({
  pluginId: "app",
  extensions: [swappableComponentsApi],
});
