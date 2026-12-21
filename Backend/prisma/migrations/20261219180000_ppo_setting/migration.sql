-- Company switch for Pre Purchase Orders. On by default, so the current flow stays until an admin turns it off.
CREATE TABLE "app_settings" (
    "id" TEXT NOT NULL,
    "ppoEnabled" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "app_settings" ("id", "ppoEnabled") VALUES ('default', true);
