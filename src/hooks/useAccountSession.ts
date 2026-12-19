import { onAuthStateChanged, type User } from "firebase/auth";
import {
  doc,
  getDoc,
  onSnapshot,
  serverTimestamp,
  writeBatch,
} from "firebase/firestore";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import {
  getFirebaseErrorMessage,
  shouldAutoActivateVerifiedStudent,
} from "../lib/appLogic";
import { clearEntry } from "../lib/entryLinks";
import {
  auth,
  authPersistenceReady,
  db,
  ensureAppCheck,
} from "../lib/firebase";
import {
  logout,
  refreshAuthToken,
  reloadAuthUser,
} from "../services/authService";
import type { AppUser, SetNotice } from "../types/domain";

export function useAccountSession(
  setMessage: SetNotice,
  onAccountChange: () => void,
) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [appUser, setAppUser] = useState<AppUser | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [isEmailVerified, setIsEmailVerified] = useState(false);
  const [isAutoActivatingStudent, setIsAutoActivatingStudent] = useState(false);
  const authenticatedUidRef = useRef<string | null>(null);
  const verificationRefreshUidRef = useRef<string | null>(null);
  const resetAccount = useEffectEvent(onAccountChange);

  const refreshVerification = useCallback(async (user: User) => {
    await reloadAuthUser(user);
    if (auth.currentUser?.uid !== user.uid) return;
    if (user.emailVerified) await refreshAuthToken(user);
    if (auth.currentUser?.uid === user.uid)
      setIsEmailVerified(user.emailVerified);
  }, []);

  const resetVerification = () => {
    setIsEmailVerified(false);
    verificationRefreshUidRef.current = null;
  };

  useEffect(() => {
    let disposed = false;
    let unsubscribeProfile: (() => void) | null = null;
    let unsubscribeAuth: () => void = () => {};
    let missingProfileTimer: ReturnType<typeof setTimeout> | null = null;
    const clearMissingProfileTimer = () => {
      if (missingProfileTimer !== null) {
        clearTimeout(missingProfileTimer);
        missingProfileTimer = null;
      }
    };
    void authPersistenceReady
      .then(() => {
        if (disposed) return;
        unsubscribeAuth = onAuthStateChanged(auth, (user) => {
          clearMissingProfileTimer();
          unsubscribeProfile?.();
          unsubscribeProfile = null;
          if (authenticatedUidRef.current !== (user?.uid ?? null)) {
            if (authenticatedUidRef.current) clearEntry();
            authenticatedUidRef.current = user?.uid ?? null;
            verificationRefreshUidRef.current = null;
            setIsAutoActivatingStudent(false);
            resetAccount();
          }
          setFirebaseUser(user);
          setIsEmailVerified(Boolean(user?.emailVerified));
          setAppUser(null);
          if (!user) {
            setIsAuthLoading(false);
            return;
          }
          void ensureAppCheck()
            .then(() => {
              if (disposed || auth.currentUser?.uid !== user.uid) return;
              unsubscribeProfile = onSnapshot(
                doc(db, "users", user.uid),
                (snapshot) => {
                  if (disposed || auth.currentUser?.uid !== user.uid) return;
                  if (snapshot.exists()) {
                    clearMissingProfileTimer();
                    const nextUser = snapshot.data() as AppUser;
                    setAppUser(nextUser);
                  } else {
                    // Registration creates the Auth user before its profile
                    // document. Do not sign the user out while that batch is
                    // still in flight; the snapshot listener will receive the
                    // document as soon as the registration commit completes.
                    setMessage(
                      "アカウント情報を準備しています。しばらくお待ちください。",
                      "info",
                    );
                    missingProfileTimer ??= setTimeout(() => {
                      missingProfileTimer = null;
                      if (disposed || auth.currentUser?.uid !== user.uid)
                        return;
                      void logout()
                        .then(() => {
                          setMessage(
                            "アカウント情報が見つかりませんでした。削除済みのアカウント、または登録が完了していない可能性があります。管理者へお問い合わせください。",
                            "error",
                          );
                        })
                        .catch((error: unknown) => {
                          setMessage(
                            `無効なログイン状態を解除できませんでした。ブラウザを再読み込みしてください。${getFirebaseErrorMessage(error)}`,
                            "error",
                          );
                        });
                    }, 8_000);
                  }
                  setIsAuthLoading(false);
                },
                (error) => {
                  if (disposed || auth.currentUser?.uid !== user.uid) return;
                  clearMissingProfileTimer();
                  setMessage(
                    `アカウント情報を読み込めませんでした。通信状態を確認して、もう一度お試しください。${getFirebaseErrorMessage(error)}`,
                    "error",
                  );
                  setIsAuthLoading(false);
                },
              );
            })
            .catch((error: unknown) => {
              if (disposed || auth.currentUser?.uid !== user.uid) return;
              setMessage(
                `安全性の確認に失敗しました。通信環境を確認して、もう一度お試しください。${getFirebaseErrorMessage(error)}`,
                "error",
              );
              setIsAuthLoading(false);
              void logout();
            });
        });
      })
      .catch((error: unknown) => {
        if (disposed) return;
        setMessage(
          `ログイン状態を保存できませんでした。${getFirebaseErrorMessage(error)}`,
          "error",
        );
        setIsAuthLoading(false);
      });
    return () => {
      disposed = true;
      clearMissingProfileTimer();
      unsubscribeProfile?.();
      unsubscribeAuth();
    };
  }, [setMessage]);

  useEffect(() => {
    if (
      !firebaseUser ||
      !appUser ||
      isEmailVerified ||
      verificationRefreshUidRef.current === firebaseUser.uid ||
      appUser.role !== "student" ||
      appUser.status !== "pending_approval"
    ) {
      return;
    }

    verificationRefreshUidRef.current = firebaseUser.uid;
    void refreshVerification(firebaseUser).catch(() => {
      if (auth.currentUser?.uid === firebaseUser.uid)
        verificationRefreshUidRef.current = null;
    });
  }, [appUser, firebaseUser, isEmailVerified, refreshVerification]);

  useEffect(() => {
    if (
      !firebaseUser ||
      !appUser ||
      !shouldAutoActivateVerifiedStudent({
        role: appUser.role,
        status: appUser.status,
        emailVerified: isEmailVerified,
        email: appUser.email ?? "",
      })
    ) {
      return;
    }

    let disposed = false;
    setIsAutoActivatingStudent(true);
    void (async () => {
      try {
        await refreshAuthToken(firebaseUser);
        if (auth.currentUser?.uid !== firebaseUser.uid) return;
        const profileRef = doc(db, "studentProfiles", firebaseUser.uid);
        const profileSnapshot = await getDoc(profileRef);
        if (auth.currentUser?.uid !== firebaseUser.uid) return;
        const batch = writeBatch(db);
        batch.update(doc(db, "users", firebaseUser.uid), {
          status: "active",
          updatedAt: serverTimestamp(),
        });
        if (profileSnapshot.exists()) {
          batch.update(profileRef, {
            status: "active",
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
        if (!disposed) {
          setMessage("");
        }
      } catch (error) {
        if (!disposed) {
          setMessage(
            `アカウントの有効化を完了できませんでした。${getFirebaseErrorMessage(error)}`,
            "error",
          );
          setIsEmailVerified(false);
          verificationRefreshUidRef.current = null;
        }
      } finally {
        if (auth.currentUser?.uid === firebaseUser.uid)
          setIsAutoActivatingStudent(false);
      }
    })();

    return () => {
      disposed = true;
    };
  }, [appUser, firebaseUser, isEmailVerified, setMessage]);

  return {
    firebaseUser,
    appUser,
    setAppUser,
    isAuthLoading,
    isEmailVerified,
    isAutoActivatingStudent,
    refreshVerification,
    resetVerification,
  };
}
