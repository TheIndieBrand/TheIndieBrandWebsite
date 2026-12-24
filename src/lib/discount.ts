// the discount code field (components/ui/DiscountField.astro)
export interface Discount {
    code: string;
    percent: number;
    // discounted months of a subscription, null: all of them
    months: number | null;
}

export function discountField(root: HTMLElement, opts: { plan?: string; onChange: (d: Discount | null) => void }) {
    const input = root.querySelector<HTMLInputElement>("[data-codigo]")!;
    const button = root.querySelector<HTMLButtonElement>("[data-aplicar]")!;
    const message = root.querySelector<HTMLElement>("[data-codigo-mensaje]")!;
    let current: Discount | null = null;

    function set(d: Discount | null, text: string, wrong = false) {
        current = d;
        message.textContent = text;
        message.classList.toggle("text-accent", wrong);
        message.classList.toggle("text-muted", !wrong);
        input.setAttribute("aria-invalid", String(wrong));
        opts.onChange(d);
    }

    function describe(d: Discount): string {
        if (opts.plan === undefined) return `${d.code}: −${d.percent} % en este pago.`;
        const months = d.months === null ? "todos los meses" : d.months === 1 ? "el primer mes" : `los primeros ${d.months} meses`;
        return `${d.code}: −${d.percent} % ${months}.`;
    }

    async function apply(): Promise<void> {
        if (button.ariaDisabled === "true") return;
        const code = input.value.trim();
        if (!code) return set(null, "");
        button.ariaDisabled = "true";
        const query = opts.plan === undefined ? "" : `?plan=${encodeURIComponent(opts.plan)}`;
        const r = await fetch(`/api/tbc/discounts/${encodeURIComponent(code)}${query}`, { credentials: "same-origin", cache: "no-store" }).catch(() => null);
        const d = await r?.json().catch(() => null);
        button.ariaDisabled = null;
        // edited meanwhile
        if (input.value.trim() !== code) return;
        if (r?.ok && d) set(d, describe(d));
        else set(null, d?.code === "discount" ? d.error : "No se ha podido comprobar el código. Vuelve a intentarlo.", true);
    }

    button.addEventListener("click", () => void apply());
    input.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        void apply();
    });
    input.addEventListener("input", (ev) => {
        ev.stopPropagation();
        if (current || message.textContent) set(null, "");
    });

    return {
        get value() {
            return current;
        },
        // a code was written but not applied: paying now would ignore it
        get pending() {
            return !current && input.value.trim() !== "";
        },
        apply,
        focus: () => input.focus(),
        reject: (text: string) => set(null, text, true),
    };
}
