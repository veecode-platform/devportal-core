import { makeStyles, withStyles } from "@material-ui/core/styles";
import { render } from "@testing-library/react";

const createProbe = () =>
  withStyles(
    { root: { color: "black" } },
    { name: "MuiSheetOrderProbe" },
  )(({ classes, className }: any) => (
    <span className={`${classes.root} ${className ?? ""}`} />
  ));

const sheetOrder = () =>
  Array.from(document.head.querySelectorAll("style[data-meta]"), (sheet) =>
    sheet.getAttribute("data-meta"),
  );

describe("Material UI sheet order", () => {
  it("places the sheet of a component copy loaded later before existing makeStyles sheets", () => {
    const HostComponent = createProbe();
    const useSidebarStyles = makeStyles({ item: { color: "white" } });
    const SidebarItem = () => (
      <HostComponent className={useSidebarStyles().item} />
    );
    const PluginCopy = createProbe();

    render(
      <>
        <SidebarItem />
        <PluginCopy />
      </>,
    );

    expect(sheetOrder()).toEqual([
      "MuiSheetOrderProbe",
      "MuiSheetOrderProbe",
      "makeStyles",
    ]);
  });
});
