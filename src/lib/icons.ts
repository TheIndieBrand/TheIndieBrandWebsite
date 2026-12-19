// Registro explícito de Bootstrap Icons (paquete oficial `bootstrap-icons`).
// Solo se incluyen en el HTML los SVG que se usan; un nombre desconocido rompe el build.
import book from "bootstrap-icons/icons/book.svg?raw";
import boxSeam from "bootstrap-icons/icons/box-seam.svg?raw";
import chatHeart from "bootstrap-icons/icons/chat-heart.svg?raw";
import check2 from "bootstrap-icons/icons/check2.svg?raw";
import clipboard from "bootstrap-icons/icons/clipboard.svg?raw";
import codeSlash from "bootstrap-icons/icons/code-slash.svg?raw";
import globe2 from "bootstrap-icons/icons/globe2.svg?raw";
import rocketTakeoff from "bootstrap-icons/icons/rocket-takeoff.svg?raw";
import arrowDown from "bootstrap-icons/icons/arrow-down.svg?raw";
import arrowLeft from "bootstrap-icons/icons/arrow-left.svg?raw";
import arrowRight from "bootstrap-icons/icons/arrow-right.svg?raw";
import arrowUpRight from "bootstrap-icons/icons/arrow-up-right.svg?raw";
import collection from "bootstrap-icons/icons/collection.svg?raw";
import compass from "bootstrap-icons/icons/compass.svg?raw";
import discord from "bootstrap-icons/icons/discord.svg?raw";
import download from "bootstrap-icons/icons/download.svg?raw";
import envelope from "bootstrap-icons/icons/envelope.svg?raw";
import flower1 from "bootstrap-icons/icons/flower1.svg?raw";
import github from "bootstrap-icons/icons/github.svg?raw";
import hourglassSplit from "bootstrap-icons/icons/hourglass-split.svg?raw";
import journalText from "bootstrap-icons/icons/journal-text.svg?raw";
import houseDoor from "bootstrap-icons/icons/house-door.svg?raw";
import list from "bootstrap-icons/icons/list.svg?raw";
import person from "bootstrap-icons/icons/person.svg?raw";
import personSlash from "bootstrap-icons/icons/person-slash.svg?raw";
import shieldLock from "bootstrap-icons/icons/shield-lock.svg?raw";
import signpostSplit from "bootstrap-icons/icons/signpost-split.svg?raw";
import terminal from "bootstrap-icons/icons/terminal.svg?raw";
import xLg from "bootstrap-icons/icons/x-lg.svg?raw";

export const icons = {
    "arrow-down": arrowDown,
    "arrow-left": arrowLeft,
    "arrow-right": arrowRight,
    "arrow-up-right": arrowUpRight,
    book,
    "box-seam": boxSeam,
    "chat-heart": chatHeart,
    check2,
    clipboard,
    "code-slash": codeSlash,
    collection,
    compass,
    discord,
    download,
    envelope,
    flower1,
    github,
    globe2,
    "hourglass-split": hourglassSplit,
    "house-door": houseDoor,
    "journal-text": journalText,
    list,
    person,
    "person-slash": personSlash,
    "rocket-takeoff": rocketTakeoff,
    "shield-lock": shieldLock,
    "signpost-split": signpostSplit,
    terminal,
    "x-lg": xLg,
} as const;

export type IconName = keyof typeof icons;
export const iconNames = Object.keys(icons) as [IconName, ...IconName[]];
