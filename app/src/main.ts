import "./theme.css";
import { mountApp } from "./shell/app-shell";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("App mount point #app was not found");

mountApp(root);
