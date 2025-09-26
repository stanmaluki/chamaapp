import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import { getAuth, signInAnonymously, signInWithCustomToken, onAuthStateChanged } from 'firebase/auth';
import { getFirestore, doc, setDoc, collection, query, onSnapshot, runTransaction, setLogLevel } from 'firebase/firestore';
import { Users, PlusCircle, ArrowLeft, Loader2, HandCoins, DollarSign, Clock, List, AlertTriangle } from 'lucide-react';

// --- GLOBAL FIREBASE VARIABLES (Mandatory Canvas Environment) ---
const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-chama-app';
const firebaseConfig = typeof __firebase_config !== 'undefined' ? JSON.parse(__firebase_config) : {};
const initialAuthToken = typeof __initial_auth_token !== 'undefined' ? __initial_auth_token : null;

// --- UTILITIES ---

/**
 * Utility to format an Ethereum address or UID for display.
 * @param {string} address The full address string.
 * @returns {string} The truncated address.
 */
const formatAddress = (address) => {
  if (!address) return "N/A";
  return `${address.substring(0, 6)}...${address.substring(address.length - 4)}`;
};

/**
 * Utility to format a future timestamp into days remaining.
 * @param {number} timestamp The future timestamp.
 * @returns {number} Days remaining.
 */
const getDaysRemaining = (timestamp) => {
  const diff = timestamp - Date.now();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
};


// --- FIREBASE / DATA HOOK (The Core Logic) ---

function useChamaData() {
  const [db, setDb] = useState(null);
  const [auth, setAuth] = useState(null);
  const [userId, setUserId] = useState(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [chamas, setChamas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // 1. Initialize Firebase and Authenticate User
  useEffect(() => {
    try {
      if (Object.keys(firebaseConfig).length === 0) {
          throw new Error("Firebase configuration is missing. Cannot initialize app.");
      }
      
      // ADDED: Enable debug logging for Firestore to diagnose permission errors clearly
      setLogLevel('debug');

      const app = initializeApp(firebaseConfig);
      const authInstance = getAuth(app);
      const firestoreInstance = getFirestore(app);
      setAuth(authInstance);
      setDb(firestoreInstance);

      // Sign in or set up auth listener
      const authenticate = async () => {
        try {
          if (initialAuthToken) {
            await signInWithCustomToken(authInstance, initialAuthToken);
          } else {
            // ADDED: Console log for debugging sign-in state
            console.log("No initial auth token provided. Signing in anonymously.");
            await signInAnonymously(authInstance);
          }
        } catch (e) {
          console.error("Authentication failed:", e);
          setError("Failed to sign in. Please check your authentication token.");
        }
      };

      const unsubscribe = onAuthStateChanged(authInstance, (user) => {
        if (user) {
          setUserId(user.uid);
        } else {
          // If auth state changes to signed out, use a temporary ID for non-public data
          setUserId(crypto.randomUUID());
        }
        setIsAuthReady(true);
      });

      authenticate();
      return () => unsubscribe();
    } catch (e) {
      console.error("Firebase Initialization Error:", e);
      setError("Critical Error: Failed to initialize Firebase.");
      setLoading(false);
    }
  }, []);

  // 2. Real-time Chama Data Fetching (onSnapshot)
  useEffect(() => {
    if (!db || !isAuthReady) return;

    // Public collection path for collaborative apps
    const chamasRef = collection(db, `artifacts/${appId}/public/data/chamas`);
    const q = query(chamasRef);

    setLoading(true);
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const chamaList = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      setChamas(chamaList);
      setLoading(false);
    }, (e) => {
      console.error("Firestore Snapshot Error:", e);
      // UPDATED: Clarified error message to guide user to the security rules fix.
      setError("Failed to fetch real-time data: Missing Permissions. You MUST check/update your Firebase Security Rules.");
      setLoading(false);
    });

    return () => unsubscribe();
  }, [db, isAuthReady]);

  // --- ACTIONS (CRUD operations) ---

  const createChama = useCallback(async (name, amount, cycleDays) => {
    if (!db || !userId) {
      setError("Database not ready or user not logged in.");
      return;
    }

    try {
      const newChamaRef = doc(collection(db, `artifacts/${appId}/public/data/chamas`));
      const newChama = {
        name,
        contributionAmount: parseFloat(amount),
        cycleLengthDays: parseInt(cycleDays),
        currentRound: 1,
        // Start date is now + cycle days
        nextPayoutDate: Date.now() + (parseInt(cycleDays) * 24 * 60 * 60 * 1000),
        members: { [userId]: { contributed: true, joinDate: Date.now() } }, // Creator is always the first member and contributes
        rotationOrder: [userId],
        creatorId: userId,
        createdAt: Date.now(),
      };
      await setDoc(newChamaRef, newChama);
      return newChamaRef.id;
    } catch (e) {
      console.error("Error creating chama:", e);
      setError("Failed to create Chama. Check console for details.");
    }
  }, [db, userId]);

  const joinChama = useCallback(async (chamaId) => {
    if (!db || !userId) return;

    const chamaRef = doc(db, `artifacts/${appId}/public/data/chamas`, chamaId);

    try {
      await runTransaction(db, async (transaction) => {
        const chamaDoc = await transaction.get(chamaRef);
        if (!chamaDoc.exists()) {
          throw "Chama does not exist!";
        }

        const data = chamaDoc.data();
        if (data.members[userId]) {
          console.log("Already a member.");
          return;
        }

        const updatedMembers = {
          ...data.members,
          [userId]: { contributed: false, joinDate: Date.now() }
        };

        const updatedRotationOrder = [...data.rotationOrder, userId];

        transaction.update(chamaRef, {
          members: updatedMembers,
          rotationOrder: updatedRotationOrder,
        });
      });
    } catch (e) {
      console.error("Transaction failed (joinChama): ", e);
      setError("Failed to join Chama.");
    }
  }, [db, userId]);


  const contribute = useCallback(async (chamaId) => {
    if (!db || !userId) return;

    const chamaRef = doc(db, `artifacts/${appId}/public/data/chamas`, chamaId);

    try {
      await runTransaction(db, async (transaction) => {
        const chamaDoc = await transaction.get(chamaRef);
        if (!chamaDoc.exists()) {
          throw "Chama does not exist!";
        }

        const data = chamaDoc.data();
        if (data.members[userId]?.contributed) {
          throw new Error("You have already contributed to this round.");
        }

        const updatedMembers = {
          ...data.members,
          [userId]: { ...data.members[userId], contributed: true }
        };

        // Check if all members have contributed
        const allContributed = Object.values(updatedMembers).every(m => m.contributed === true);

        let updateData = { members: updatedMembers };

        // If all members have contributed, finalize the round
        if (allContributed) {
          // Find the next recipient index based on currentRound
          const nextRecipientIndex = data.currentRound % data.rotationOrder.length;
          const nextRecipientId = data.rotationOrder[nextRecipientIndex];
          console.log(`Round ${data.currentRound} finished. Starting Round ${data.currentRound + 1}. Payout to: ${formatAddress(nextRecipientId)}`);

          // Reset contributions for the new round
          const resetMembers = Object.keys(updatedMembers).reduce((acc, key) => {
              // The recipient of the *next* round (which is nextRecipientId) will be set to false initially
              // But since we increment currentRound *after* calculating nextRecipientIndex, the logic is simpler:
              // Everyone needs to contribute again, regardless of who just got paid.
              acc[key] = { ...updatedMembers[key], contributed: false };
              return acc;
          }, {});

          updateData = {
              members: resetMembers, // All set to un-contributed for the next round
              currentRound: data.currentRound + 1,
              nextPayoutDate: Date.now() + (data.cycleLengthDays * 24 * 60 * 60 * 1000),
          };
          // NOTE: The actual token transfer (Scaffold-ETH/MultiBaas) is simulated here but would happen on-chain
        }

        transaction.update(chamaRef, updateData);
      });
    } catch (e) {
      console.error("Transaction failed (contribute): ", e);
      setError(e.message || "Failed to submit contribution.");
      throw e; // Re-throw to handle in UI
    }
  }, [db, userId]);


  return {
    chamas,
    userId,
    loading,
    error,
    isAuthReady,
    actions: { createChama, joinChama, contribute },
  };
}

// --- UI COMPONENTS ---

const ChamaList = ({ chamas, userId, joinChama, navigate, openCreateModal }) => {
  if (chamas.length === 0) {
    return (
      <div className="text-center p-10">
        <h2 className="text-2xl font-bold text-gray-700">No Chamas Found</h2>
        <p className="text-gray-500 mt-2">Be the first to create one!</p>
        <button className="btn btn-primary mt-4" onClick={openCreateModal}>
          <PlusCircle className="w-5 h-5 mr-2" /> Create New Chama
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center mb-6">
        <h2 className="text-2xl font-bold text-gray-800 flex items-center">
          <List className="w-6 h-6 mr-2 text-indigo-500" /> Available Chamas
        </h2>
        <button className="btn btn-primary btn-sm" onClick={openCreateModal}>
          <PlusCircle className="w-4 h-4" /> Create
        </button>
      </div>

      {chamas.map(chama => {
        const memberIds = Object.keys(chama.members);
        const isMember = memberIds.includes(userId);
        const totalPool = memberIds.length * chama.contributionAmount;
        const missingContributions = memberIds.filter(id => !chama.members[id].contributed).length;

        return (
          <div key={chama.id} className="card bg-base-100 shadow-lg border border-gray-100 transition-transform duration-300 hover:scale-[1.01]">
            <div className="card-body p-5">
              <h3 className="card-title text-indigo-700">{chama.name}</h3>
              <p className="text-sm text-gray-500 mb-2">ID: {chama.id}</p>

              <div className="grid grid-cols-2 gap-3 text-sm font-medium">
                <div className="flex items-center text-gray-600"><DollarSign className="w-4 h-4 mr-1 text-green-500" /> Amount: <span className='font-bold ml-1'>{chama.contributionAmount} ETH</span></div>
                <div className="flex items-center text-gray-600"><Users className="w-4 h-4 mr-1 text-blue-500" /> Members: <span className='font-bold ml-1'>{memberIds.length}</span></div>
                <div className="flex items-center text-gray-600"><Clock className="w-4 h-4 mr-1 text-yellow-500" /> Cycle: <span className='font-bold ml-1'>{chama.cycleLengthDays} Days</span></div>
                <div className="flex items-center text-gray-600"><HandCoins className="w-4 h-4 mr-1 text-red-500" /> Pool: <span className='font-bold ml-1'>{totalPool.toFixed(2)} ETH</span></div>
              </div>

              <div className="card-actions justify-end mt-4">
                {isMember ? (
                  <button className="btn btn-sm btn-info" onClick={() => navigate('dashboard', chama.id)}>
                    View Dashboard
                  </button>
                ) : (
                  <button className="btn btn-sm btn-success" onClick={() => joinChama(chama.id)}>
                    Join Chama
                  </button>
                )}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
};

const CreateChamaModal = ({ close, createChama, navigate }) => {
  const [name, setName] = useState('');
  const [amount, setAmount] = useState('0.01');
  const [days, setDays] = useState('7');
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setFormError(null);

    if (!name || name.length < 3) return setFormError("Name must be at least 3 characters.");
    if (parseFloat(amount) <= 0) return setFormError("Contribution amount must be positive.");
    if (parseInt(days) < 1) return setFormError("Cycle must be at least 1 day.");

    setLoading(true);
    try {
      const newId = await createChama(name, amount, days);
      if (newId) {
        navigate('dashboard', newId);
        close();
      }
    } catch (e) {
      setFormError(e.message || "An unknown error occurred during creation.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="modal modal-open">
      <div className="modal-box w-11/12 max-w-lg">
        <h3 className="font-bold text-2xl text-indigo-700">Create a New Chama (ROSCA)</h3>
        <p className="py-4 text-gray-600">Define the rules for your new decentralized savings club.</p>

        <form onSubmit={handleSubmit} className="space-y-4">
          <input
            type="text"
            placeholder="Chama Name (e.g., Hackathon Success Group)"
            className="input input-bordered w-full"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
          />

          <label className="label">
            <span className="label-text">Contribution Amount (ETH)</span>
          </label>
          <input
            type="number"
            step="0.001"
            placeholder="0.01"
            className="input input-bordered w-full"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />

          <label className="label">
            <span className="label-text">Cycle Length (Days)</span>
          </label>
          <input
            type="number"
            step="1"
            placeholder="7"
            className="input input-bordered w-full"
            value={days}
            onChange={(e) => setDays(e.target.value)}
            required
          />

          {formError && (
            <div className="alert alert-error shadow-lg">
              <div>
                <AlertTriangle className="w-5 h-5" />
                <span>{formError}</span>
              </div>
            </div>
          )}

          <div className="modal-action">
            <button type="button" className="btn btn-ghost" onClick={close} disabled={loading}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={loading}>
              {loading ? <Loader2 className="animate-spin w-5 h-5" /> : 'Create Chama'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};


const ChamaDashboard = ({ chama, userId, contribute, navigate }) => {
  const [contributing, setContributing] = useState(false);
  const [txnMessage, setTxnMessage] = useState(null);

  const memberIds = useMemo(() => Object.keys(chama.members), [chama.members]);
  const totalPool = memberIds.length * chama.contributionAmount;
  const daysUntilPayout = getDaysRemaining(chama.nextPayoutDate);
  const contributionsMade = memberIds.filter(id => chama.members[id].contributed).length;
  const contributionsNeeded = memberIds.length - contributionsMade;
  const isUserContributed = chama.members[userId]?.contributed;

  // Determine the current recipient for the *completed* round
  // The person at the index before the new round starts is the recipient of the previous round's pot.
  // In our model, the 'currentRound' is the one being collected for, so the recipient for the *previous* round's funds
  // is calculated by (currentRound - 1) % rotationOrder.length.
  // If currentRound is 1 (first round), no one has received a payout yet.
  const payoutIndex = (chama.currentRound - 1 + chama.rotationOrder.length) % chama.rotationOrder.length;
  const currentRecipientId = chama.rotationOrder[payoutIndex];
  const isUserRecipient = currentRecipientId === userId;
  const currentRecipientAddress = chama.rotationOrder.find((_, index) => index === payoutIndex);
  
  // New round recipient is the person who will get paid when the CURRENT round (chama.currentRound) completes.
  const nextRecipientIndex = chama.currentRound % chama.rotationOrder.length;
  const nextRecipientId = chama.rotationOrder[nextRecipientIndex];


  const handleContribute = async () => {
    setTxnMessage(null);
    setContributing(true);
    try {
      // Simulate interaction with MultiBaas: submitting the transaction to the EVM
      setTxnMessage({ type: 'info', text: 'Submitting contribution transaction via MultiBaas...' });
      await new Promise(resolve => setTimeout(resolve, 1500)); // Simulating network latency

      await contribute(chama.id);

      setTxnMessage({ type: 'success', text: `Contribution successful! MultiBaas event indexed, Firestore updated.` });
    } catch (e) {
      setTxnMessage({ type: 'error', text: e.message || 'Transaction failed. Please try again.' });
    } finally {
      setContributing(false);
    }
  };

  return (
    <div className="p-4 sm:p-8">
      <button className="btn btn-ghost btn-sm mb-6 text-gray-600" onClick={() => navigate('list')}>
        <ArrowLeft className="w-4 h-4" /> Back to Chamas
      </button>

      <div className="bg-white shadow-2xl rounded-xl p-6 md:p-10 border-t-8 border-indigo-600">
        <h1 className="text-3xl font-extrabold text-indigo-700 mb-1">{chama.name}</h1>
        <p className="text-sm text-gray-500 mb-6">Chama ID: {chama.id}</p>

        {/* User Status Card */}
        <div className="mb-8 p-4 bg-indigo-50 border-l-4 border-indigo-500 rounded-lg shadow-inner">
          <h2 className="text-lg font-semibold text-indigo-800 flex items-center mb-1">
            <HandCoins className="w-5 h-5 mr-2" /> Your Status (Round {chama.currentRound})
          </h2>
          <p className="text-sm text-indigo-700">
            <span className="font-semibold">Your Wallet:</span> {formatAddress(userId)}
          </p>
          <div className={`mt-2 p-2 rounded-lg font-bold text-center ${
            isUserContributed ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
          }`}>
            {isUserContributed ? "✅ Contributed (Thank You!)" : "⚠️ Contribution DUE!"}
          </div>
        </div>

        {/* Stats Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <StatCard
            title={`Total Pool (Round ${chama.currentRound})`}
            value={`${totalPool.toFixed(4)} ETH`}
            icon={<DollarSign className="w-6 h-6 text-green-500" />}
          />
          <StatCard
            title="Next Payout Recipient"
            value={formatAddress(nextRecipientId)}
            icon={<Users className="w-6 h-6 text-blue-500" />}
          />
          <StatCard
            title="Payout Due In"
            value={`${daysUntilPayout} days`}
            icon={<Clock className="w-6 h-6 text-yellow-500" />}
          />
          <StatCard
            title="Contributions Needed"
            value={contributionsNeeded}
            icon={<HandCoins className="w-6 h-6 text-red-500" />}
          />
        </div>

        {/* Main Action & Transaction Area */}
        <div className="flex flex-col md:flex-row gap-6 mb-8">
          <div className="md:w-1/2 p-6 bg-white rounded-xl shadow-lg border border-gray-200">
            <h2 className="text-xl font-semibold text-gray-700 mb-4">Send Your Contribution</h2>
            <p className="text-2xl font-mono text-gray-800 mb-6 font-bold">
              {chama.contributionAmount} ETH
            </p>

            <button
              className={`btn btn-primary btn-lg w-full transition-all duration-300 ${isUserContributed || contributing ? 'opacity-70 cursor-not-allowed' : ''}`}
              onClick={handleContribute}
              disabled={isUserContributed || contributing}
            >
              {contributing ? (
                <>
                  <Loader2 className="animate-spin w-5 h-5 mr-2" />
                  Processing TX...
                </>
              ) : isUserContributed ? (
                "Contribution Sent"
              ) : (
                "Contribute Now (On-Chain Sim)"
              )}
            </button>
          </div>

          {/* Current Recipient Info */}
          <div className="md:w-1/2 p-6 bg-yellow-50 border-l-4 border-yellow-400 rounded-xl shadow-md">
            <h2 className="text-xl font-bold text-yellow-800 mb-2">
              Current Payout Cycle
            </h2>
            <p className="text-sm text-gray-600 mb-2">
              <span className="font-semibold">Round:</span> {chama.currentRound}
            </p>
            <p className="text-gray-700 mb-4 font-mono text-lg">
              Recipient: {formatAddress(nextRecipientId)}
            </p>
            {isUserRecipient && <p className="badge badge-warning font-bold">You are the next scheduled recipient!</p>}
            <p className="text-xs text-gray-500 mt-2">
              Funds are automatically transferred upon the cycle's completion, ensuring trustless rotation.
            </p>
          </div>
        </div>

        {/* Message/Transaction Area */}
        {txnMessage && (
          <div className={`p-4 rounded-xl mb-6 ${
            txnMessage.type === 'success' ? 'bg-green-100 text-green-700' :
            txnMessage.type === 'error' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'
          }`}>
            <p className="font-medium">{txnMessage.text}</p>
          </div>
        )}

        {/* Member List */}
        <div className="mt-8">
          <h2 className="text-2xl font-bold text-gray-800 mb-4 border-b pb-2">Member Status ({memberIds.length} Total)</h2>
          <ul className="space-y-3">
            {chama.rotationOrder.map((memberId, index) => {
              const member = chama.members[memberId];
              const isPaid = member?.contributed;

              return (
                <li
                  key={memberId}
                  className={`flex justify-between items-center p-4 rounded-xl shadow-sm transition-all duration-200 ${
                    nextRecipientId === memberId ? 'bg-indigo-100 border-2 border-indigo-500' :
                    isPaid ? 'bg-green-50' : 'bg-red-50'
                  }`}
                >
                  <div className="font-mono text-sm text-gray-700">
                    {formatAddress(memberId)}
                    {memberId === userId && <span className="ml-2 badge badge-info">You</span>}
                  </div>
                  <div className="flex items-center space-x-2">
                    {nextRecipientId === memberId && <span className="badge badge-info font-bold">Next Recipient</span>}
                    {isPaid ? (
                      <span className="text-green-600 font-semibold">✅ Paid</span>
                    ) : (
                      <span className="text-red-600 font-semibold">❌ Due</span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
};


// Helper component for statistics cards
const StatCard = ({ icon, title, value }) => (
  <div className="card bg-white p-4 rounded-xl shadow-md border border-gray-100 flex flex-col justify-between">
    <div className="flex items-center mb-2">
      <div className="p-2 bg-gray-100 rounded-full mr-3">{icon}</div>
      <h3 className="text-sm font-semibold text-gray-700">{title}</h3>
    </div>
    <div className="text-2xl font-extrabold text-gray-900 overflow-hidden text-ellipsis">
      {value}
    </div>
  </div>
);


// --- MAIN APP COMPONENT ---

export default function App() {
  const { chamas, userId, loading, error, isAuthReady, actions } = useChamaData();
  const [currentPage, setCurrentPage] = useState('list');
  const [currentChamaId, setCurrentChamaId] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [globalMessage, setGlobalMessage] = useState(null); // ADDED: State for global notifications

  const navigate = useCallback((page, id = null) => {
    setCurrentPage(page);
    setCurrentChamaId(id);
  }, []);

  const currentChama = useMemo(() => chamas.find(c => c.id === currentChamaId), [chamas, currentChamaId]);

  // Handle navigation redirect if a Chama is selected but no longer exists
  useEffect(() => {
    if (currentPage === 'dashboard' && currentChamaId && !currentChama && !loading) {
      // FIXED: Replaced alert() with global message state for UI compliance.
      setGlobalMessage({ type: 'error', text: "The selected Chama was not found or has been deleted. Returning to list." });
      navigate('list');
    }
  }, [currentPage, currentChamaId, currentChama, loading, navigate]);

  const renderContent = () => {
    if (!isAuthReady || loading) {
      return (
        <div className="flex flex-col items-center justify-center min-h-screen text-gray-600">
          <Loader2 className="animate-spin w-10 h-10 text-indigo-500 mb-4" />
          <p className="text-xl font-medium">Initializing Authentication & Real-time Data...</p>
        </div>
      );
    }

    if (error) {
      return (
        <div className="alert alert-error shadow-lg my-10 max-w-lg mx-auto">
          <div>
            <AlertTriangle className="w-6 h-6" />
            <span>Error: {error}</span>
          </div>
        </div>
      );
    }

    switch (currentPage) {
      case 'list':
        return (
          <ChamaList
            chamas={chamas}
            userId={userId}
            joinChama={actions.joinChama}
            navigate={navigate}
            openCreateModal={() => setShowCreateModal(true)}
          />
        );
      case 'dashboard':
        if (currentChama) {
          return (
            <ChamaDashboard
              chama={currentChama}
              userId={userId}
              contribute={actions.contribute}
              navigate={navigate}
            />
          );
        }
        return <p className="p-10 text-center">Chama data not loaded.</p>;
      default:
        return <p className="p-10 text-center">404 Not Found</p>;
    }
  };

  return (
    <div className="min-h-screen bg-gray-50 font-sans">
      <div className="navbar bg-indigo-700 shadow-lg text-white p-4">
        <div className="flex-1">
          <a className="text-xl font-extrabold uppercase tracking-wider">dChama Sprint <span className='text-yellow-300'>(ROSCA)</span></a>
        </div>
        <div className="flex-none">
          {userId && (
            <div className="text-xs sm:text-sm font-mono opacity-80 mr-4">
              User ID: {formatAddress(userId)}
            </div>
          )}
        </div>
      </div>

      <div className="max-w-6xl mx-auto py-8 px-4">
        {/* ADDED: Display global messages */}
        {globalMessage && (
          <div className={`p-4 rounded-xl mb-6 mx-4 ${
            globalMessage.type === 'error' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'
          }`}>
            <p className="font-medium flex items-center">
                <AlertTriangle className="w-5 h-5 mr-2" />
                {globalMessage.text}
            </p>
            <button className="btn btn-xs btn-ghost mt-2" onClick={() => setGlobalMessage(null)}>Dismiss</button>
          </div>
        )}
        {renderContent()}
      </div>

      {showCreateModal && (
        <CreateChamaModal
          close={() => setShowCreateModal(false)}
          createChama={actions.createChama}
          navigate={navigate}
        />
      )}
    </div>
  );
}
