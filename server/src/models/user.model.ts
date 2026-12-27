import type { OAuthProvider } from "../config/oauth.js";
import { prisma } from "../config/database.js";

// Neon's hosted pooler can take several seconds to hand out a freshly opened
// connection (especially over a slow or lossy link). Prisma's default 2s
// interactive-transaction wait is too short for that, so sign-in failed with
// P2028 ("Unable to start a transaction in the given time") whenever the pool
// was cold. Give connection acquisition and the auth writes room to finish.
const AUTH_TRANSACTION_OPTIONS = { maxWait: 15_000, timeout: 20_000 } as const;

type OAuthProfile = {
  provider: OAuthProvider;
  providerAccountId: string;
  email: string;
  name: string;
};

export const userModel = {
  findById(id: string) {
    return prisma.user.findUnique({
      where: { id },
      include: { identities: { select: { provider: true } } }
    });
  },

  findByEmail(email: string) {
    return prisma.user.findUnique({
      where: { email },
      include: { identities: { select: { provider: true } } }
    });
  },

  updateName(id: string, name: string) {
    return prisma.user.update({ where: { id }, data: { name } });
  },

  getPublicFeedPreference(id: string) {
    return prisma.user.findUnique({
      where: { id },
      select: { publicFeedOptOut: true }
    });
  },

  setPublicFeedOptOut(id: string, publicFeedOptOut: boolean) {
    return prisma.user.update({
      where: { id },
      data: { publicFeedOptOut },
      select: { publicFeedOptOut: true }
    });
  },

  delete(id: string) {
    return prisma.user.delete({ where: { id } });
  },

  async findOrCreateFromOAuth(profile: OAuthProfile) {
    return prisma.$transaction(async (transaction) => {
      const identity = await transaction.oAuthIdentity.findUnique({
        where: {
          provider_providerAccountId: {
            provider: profile.provider,
            providerAccountId: profile.providerAccountId
          }
        },
        include: { user: true }
      });

      if (identity) {
        return { user: identity.user, created: false };
      }

      const existingUser = await transaction.user.findUnique({
        where: { email: profile.email }
      });

      if (existingUser) {
        await transaction.oAuthIdentity.create({
          data: {
            provider: profile.provider,
            providerAccountId: profile.providerAccountId,
            userId: existingUser.id
          }
        });
        return { user: existingUser, created: false };
      }

      const user = await transaction.user.create({
        data: {
          email: profile.email,
          name: profile.name,
          identities: {
            create: {
              provider: profile.provider,
              providerAccountId: profile.providerAccountId
            }
          }
        }
      });
      return { user, created: true };
    }, AUTH_TRANSACTION_OPTIONS);
  },

  async linkIdentity(userId: string, provider: OAuthProvider, providerAccountId: string) {
    const existing = await prisma.oAuthIdentity.findUnique({
      where: { provider_providerAccountId: { provider, providerAccountId } }
    });
    if (existing) {
      return existing.userId === userId ? "already" as const : "conflict" as const;
    }
    await prisma.oAuthIdentity.create({ data: { provider, providerAccountId, userId } });
    return "linked" as const;
  },

  async findOrCreateFromVerifiedEmail(email: string, name: string) {
    return prisma.$transaction(async (transaction) => {
      const existing = await transaction.user.findUnique({ where: { email } });
      const user = await transaction.user.upsert({
        where: { email },
        create: { email, name },
        update: {}
      });

      await transaction.oAuthIdentity.upsert({
        where: {
          provider_providerAccountId: {
            provider: "email",
            providerAccountId: email
          }
        },
        create: {
          provider: "email",
          providerAccountId: email,
          userId: user.id
        },
        update: {}
      });

      return { user, created: !existing };
    }, AUTH_TRANSACTION_OPTIONS);
  }
};
