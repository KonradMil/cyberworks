/** The settings screen „Ustawienia” (`t.settings.…`). */
export const settings = {
  title: "Ustawienia",
  lead: "Odbiorcy powiadomień i adresy, którym ufamy.",
  recipients: {
    title: "Odbiorcy powiadomień",
    description: "E-mail o każdym alarmie, SMS tylko o krytycznych, podsumowanie codziennie o 7:00.",
    add: "Dodaj odbiorcę",
    edit: "Edytuj",
    delete: "Usuń",
    deleteTitle: (name: string) => `Usunąć odbiorcę ${name}?`,
    deleteDescription: "Przestanie dostawać powiadomienia.",
    deleted: "Odbiorca usunięty.",
    empty: "Brak odbiorców – alarmy nie będą nikomu wysyłane.",
    columns: { name: "Imię i nazwisko", email: "E-mail", phone: "Telefon", channels: "Powiadomienia" },
    channels: { emailAll: "e-mail", smsCritical: "SMS (krytyczne)", digest: "podsumowanie" },
    noChannels: "żadne",
    formTitleNew: "Nowy odbiorca",
    formTitleEdit: "Edycja odbiorcy",
    name: "Imię i nazwisko",
    email: "E-mail",
    phone: "Telefon (E.164)",
    phonePlaceholder: "+48600100200",
    emailAll: "E-mail o każdym alarmie",
    smsCritical: "SMS o krytycznych alarmach",
    digest: "Poranne podsumowanie e-mailem",
  },
  ipLists: {
    tunnelIps: {
      title: "Serwer pośredniczący",
      description: "Adresy serwera pośredniczącego (IP lub zakres CIDR). Logowanie administracyjne SSH spoza nich to alarm.",
    },
    allowedIps: {
      title: "Adresy dozwolone",
      description:
        "Nasze serwery, Cloudflare i inne zaufane adresy (IP lub CIDR) – nie wywołują alarmów o adresach. Nie dotyczy logowania administracyjnego SSH: ono zawsze musi iść przez serwer pośredniczący.",
    },
    label: "Jeden adres lub zakres w wierszu",
    placeholder: "np. 203.0.113.10 albo 10.0.0.0/8",
    count: (n: number) => `Wpisów: ${n}`,
  },
} as const;
