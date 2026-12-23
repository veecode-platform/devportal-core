// @types/react-helmet brings the types of React 19, and the app is on 18.
declare module "react-helmet" {
  export const Helmet: import("react").ComponentType<{
    titleTemplate?: string;
    defaultTitle?: string;
  }>;
}
