// fills a PlanLogo component
export function paintLogo(root: ParentNode, name: string, url: string | null) {
    const img = root.querySelector<HTMLImageElement>("[data-logo-img]")!;
    const letter = root.querySelector<HTMLElement>("[data-logo-letra]")!;
    const show = (logo: boolean) => {
        img.hidden = !logo;
        letter.hidden = logo;
    };
    letter.textContent = (Array.from(name.trim())[0] ?? "").toUpperCase();
    img.onerror = () => show(false);
    show(!!url);
    if (url) img.src = url;
}
