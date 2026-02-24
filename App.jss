import React, { useState, useEffect, useRef } from 'react';
import { initializeApp } from 'firebase/app';
import { 
  getAuth, 
  signInAnonymously, 
  signInWithCustomToken, 
  onAuthStateChanged 
} from 'firebase/auth';
import { 
  getFirestore, 
  collection, 
  addDoc, 
  setDoc,
  doc,
  query, 
  onSnapshot, 
  serverTimestamp,
  deleteDoc
} from 'firebase/firestore';
import { 
  Send, User, UserPlus, CheckCheck, Settings, X, Save, 
  MessageSquare, Bell, BellOff, Volume2, Users, Phone, Video,
  Search, Plus, ArrowLeft, PhoneOff, Video as VideoIcon
} from 'lucide-react';

// Firebase yapılandırması (Ortamdan otomatik alınır)
const firebaseConfig = JSON.parse(__firebase_config);
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const appId = typeof __app_id !== 'undefined' ? __app_id : 'whatsapp-call-v1';

// WebRTC STUN Sunucuları (Bağlantı kurmak için gerekli)
const servers = {
  iceServers: [
    { urls: ['stun:stun1.l.google.com:19302', 'stun:stun2.l.google.com:19302'] },
  ],
  iceCandidatePoolSize: 10,
};

export default function App() {
  const [user, setUser] = useState(null);
  const [messages, setMessages] = useState([]);
  const [contacts, setContacts] = useState({});
  const [groups, setGroups] = useState([]);
  const [activeChat, setActiveChat] = useState({ id: 'genel', name: 'Genel Oda', type: 'group' });
  const [myProfile, setMyProfile] = useState({ name: 'Kullanıcı' });
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [showSettings, setShowSettings] = useState(false);
  const [view, setView] = useState('chats'); 

  // Arama State'leri
  const [isCalling, setIsCalling] = useState(false);
  const [incomingCall, setIncomingCall] = useState(null);
  const [localStream, setLocalStream] = useState(null);
  const [remoteStream, setRemoteStream] = useState(null);
  const [callType, setCallType] = useState('video'); 

  const scrollRef = useRef(null);
  const pc = useRef(new RTCPeerConnection(servers));
  const localVideoRef = useRef(null);
  const remoteVideoRef = useRef(null);
  const audioRef = useRef(null);

  useEffect(() => {
    const initAuth = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else {
          await signInAnonymously(auth);
        }
      } catch (e) { console.error(e); }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      if (u) setLoading(false);
    });
    return () => unsubscribe();
  }, []);

  useEffect(() => {
    if (!user) return;

    // Gelen Aramaları Dinle
    const callUnsub = onSnapshot(doc(db, 'artifacts', appId, 'users', user.uid, 'calls', 'current'), (snapshot) => {
      if (snapshot.exists() && !isCalling) {
        setIncomingCall(snapshot.data());
      } else if (!snapshot.exists() && isCalling) {
        endCall();
      }
    }, (err) => console.error("Arama hatası:", err));

    // Profil ve Rehber Verileri
    onSnapshot(doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info'), (d) => d.exists() && setMyProfile(d.data()));
    onSnapshot(collection(db, 'artifacts', appId, 'users', user.uid, 'contacts'), (s) => {
      const list = {};
      s.docs.forEach(d => { list[d.id] = d.data().name; });
      setContacts(list);
    }, (err) => console.error("Rehber hatası:", err));
    
    onSnapshot(collection(db, 'artifacts', appId, 'public', 'data', 'groups'), (s) => {
      setGroups([{ id: 'genel', name: 'Genel Oda' }, ...s.docs.map(d => ({ id: d.id, ...d.data() }))]);
    }, (err) => console.error("Grup hatası:", err));

    // Mesajlaşma Akışı
    const msgQuery = query(collection(db, 'artifacts', appId, 'public', 'data', `msgs_${activeChat.id}`));
    const msgUnsub = onSnapshot(msgQuery, (s) => {
      const msgs = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
      setMessages(msgs);
      setTimeout(() => scrollRef.current?.scrollIntoView({ behavior: 'smooth' }), 100);
    }, (err) => console.error("Mesaj akış hatası:", err));

    return () => { callUnsub(); msgUnsub(); };
  }, [user, activeChat, isCalling]);

  // MEDYA VE ARAMA FONKSİYONLARI
  const setupMedia = async (type) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: type === 'video',
        audio: true,
      });
      setLocalStream(stream);
      stream.getTracks().forEach((track) => pc.current.addTrack(track, stream));
      pc.current.ontrack = (event) => setRemoteStream(event.streams[0]);
      if (localVideoRef.current) localVideoRef.current.srcObject = stream;
      return stream;
    } catch (err) {
      alert("Kamera/Mikrofon izni verilmedi veya cihaz bulunamadı.");
    }
  };

  const startCall = async (type) => {
    if (activeChat.id === 'genel') return alert("Grup araması şu an kapalı.");
    setCallType(type);
    setIsCalling(true);
    const stream = await setupMedia(type);
    if (!stream) return setIsCalling(false);

    const callDoc = doc(db, 'artifacts', appId, 'users', activeChat.id, 'calls', 'current');
    const offerDescription = await pc.current.createOffer();
    await pc.current.setLocalDescription(offerDescription);

    await setDoc(callDoc, {
      offer: { type: offerDescription.type, sdp: offerDescription.sdp },
      from: user.uid,
      fromName: myProfile.name,
      type: type
    });

    onSnapshot(callDoc, (snapshot) => {
      const data = snapshot.data();
      if (!pc.current.currentRemoteDescription && data?.answer) {
        pc.current.setRemoteDescription(new RTCSessionDescription(data.answer));
      }
    });
  };

  const answerCall = async () => {
    setIsCalling(true);
    setCallType(incomingCall.type);
    const stream = await setupMedia(incomingCall.type);
    if (!stream) return;

    const callDoc = doc(db, 'artifacts', appId, 'users', user.uid, 'calls', 'current');
    await pc.current.setRemoteDescription(new RTCSessionDescription(incomingCall.offer));
    const answerDescription = await pc.current.createAnswer();
    await pc.current.setLocalDescription(answerDescription);
    await setDoc(callDoc, { answer: { type: answerDescription.type, sdp: answerDescription.sdp } }, { merge: true });
    setIncomingCall(null);
  };

  const endCall = async () => {
    if (localStream) localStream.getTracks().forEach(t => t.stop());
    setIsCalling(false);
    setLocalStream(null);
    setRemoteStream(null);
    const targetId = incomingCall ? user.uid : activeChat.id;
    await deleteDoc(doc(db, 'artifacts', appId, 'users', targetId, 'calls', 'current')).catch(() => {});
    pc.current.close();
    pc.current = new RTCPeerConnection(servers);
  };

  useEffect(() => {
    if (remoteVideoRef.current && remoteStream) remoteVideoRef.current.srcObject = remoteStream;
  }, [remoteStream]);

  if (loading || !user) return <div className="h-screen flex items-center justify-center bg-[#075e54] text-white italic">Bağlanıyor...</div>;

  return (
    <div className="flex flex-col h-screen bg-[#e5ddd5] font-sans overflow-hidden">
      <audio ref={audioRef} src="https://assets.mixkit.co/active_storage/sfx/2354/2354-preview.mp3" />

      {/* ARAMA EKRANI */}
      {isCalling && (
        <div className="fixed inset-0 z-[200] bg-slate-900 flex flex-col items-center justify-center text-white">
          <div className="relative w-full h-full flex items-center justify-center">
            {callType === 'video' ? (
              <>
                <video ref={remoteVideoRef} autoPlay playsInline className="w-full h-full object-cover" />
                <video ref={localVideoRef} autoPlay playsInline muted className="absolute top-4 right-4 w-32 h-44 object-cover rounded-xl border-2 border-emerald-500 shadow-2xl" />
              </>
            ) : (
              <div className="text-center">
                <div className="w-32 h-32 bg-emerald-600 rounded-full flex items-center justify-center mx-auto mb-4 animate-pulse"><User size={64} /></div>
                <h2 className="text-2xl font-bold">{activeChat.name}</h2>
                <p className="text-emerald-400">Konuşuluyor...</p>
              </div>
            )}
          </div>
          <div className="absolute bottom-10"><button onClick={endCall} className="w-16 h-16 bg-red-600 rounded-full flex items-center justify-center shadow-xl hover:scale-110 transition-transform"><PhoneOff size={32} /></button></div>
        </div>
      )}

      {/* GELEN ARAMA BİLDİRİMİ */}
      {incomingCall && !isCalling && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[300] w-[90%] max-w-sm bg-white rounded-2xl shadow-2xl border-2 border-emerald-500 p-4 animate-bounce">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 bg-emerald-100 rounded-full flex items-center justify-center text-emerald-700">{incomingCall.type === 'video' ? <VideoIcon /> : <Phone />}</div>
              <div>
                <p className="text-[10px] font-bold text-emerald-600 uppercase">Gelen Arama</p>
                <h3 className="font-bold text-slate-800">{incomingCall.fromName}</h3>
              </div>
            </div>
            <div className="flex gap-2">
              <button onClick={() => deleteDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'calls', 'current'))} className="p-3 bg-slate-100 rounded-full hover:bg-slate-200 transition-colors"><X size={20} /></button>
              <button onClick={answerCall} className="p-3 bg-emerald-600 text-white rounded-full shadow-lg hover:bg-emerald-700 transition-colors"><Phone size={20} /></button>
            </div>
          </div>
        </div>
      )}

      {/* HEADER */}
      <header className="bg-[#075e54] text-white p-3 flex items-center justify-between shadow-md z-30 shrink-0">
        <div className="flex items-center gap-3">
          {view === 'chat-detail' && <button onClick={() => setView('chats')} className="md:hidden"><ArrowLeft size={24} /></button>}
          <div className="w-10 h-10 bg-emerald-100 rounded-full flex items-center justify-center text-emerald-800 font-bold border-2 border-white/20">{activeChat.name[0].toUpperCase()}</div>
          <div>
            <h1 className="font-bold text-sm truncate max-w-[120px]">{activeChat.name}</h1>
            <p className="text-[10px] text-emerald-200 uppercase font-bold tracking-tighter">Aktif</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {activeChat.type !== 'group' && (
            <>
              <button onClick={() => startCall('voice')} className="p-2 hover:bg-white/10 rounded-full transition-colors"><Phone size={20}/></button>
              <button onClick={() => startCall('video')} className="p-2 hover:bg-white/10 rounded-full transition-colors"><VideoIcon size={20}/></button>
            </>
          )}
          <button onClick={() => setShowSettings(true)} className="p-2 hover:bg-white/10 rounded-full transition-colors"><Settings size={20}/></button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* SOL LİSTE */}
        <aside className={`w-full md:w-80 bg-white border-r flex flex-col ${view === 'chat-detail' ? 'hidden md:flex' : 'flex'}`}>
          <div className="p-3 bg-slate-50 border-b">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 text-slate-400" size={16}/>
              <input className="w-full bg-white border rounded-full py-2 pl-10 pr-4 text-xs outline-none focus:border-emerald-500 transition-colors" placeholder="Ara..."/>
            </div>
          </div>
          <div className="flex-1 overflow-y-auto custom-sb">
             <p className="text-[10px] font-bold text-slate-400 p-3 uppercase tracking-widest">Sohbetler</p>
             {groups.map(g => (
               <div key={g.id} onClick={() => { setActiveChat(g); setView('chat-detail'); }} className={`flex items-center gap-3 p-4 cursor-pointer hover:bg-slate-50 transition-colors ${activeChat.id === g.id ? 'bg-emerald-50 border-r-4 border-emerald-600' : ''}`}>
                 <div className="w-12 h-12 bg-slate-200 rounded-full flex items-center justify-center text-slate-500"><Users size={24}/></div>
                 <div className="flex-1">
                   <h3 className="font-bold text-sm text-slate-800">{g.name}</h3>
                   <p className="text-xs text-slate-400 truncate">Gruba katılmak için dokun</p>
                 </div>
               </div>
             ))}
             {Object.entries(contacts).map(([id, name]) => (
               <div key={id} onClick={() => { setActiveChat({id, name, type:'private'}); setView('chat-detail'); }} className={`flex items-center gap-3 p-4 cursor-pointer hover:bg-slate-50 transition-colors ${activeChat.id === id ? 'bg-emerald-50 border-r-4 border-emerald-600' : ''}`}>
                 <div className="w-12 h-12 bg-emerald-600 rounded-full flex items-center justify-center text-white font-bold text-lg">{name[0]}</div>
                 <div className="flex-1">
                   <h3 className="font-bold text-sm text-slate-800">{name}</h3>
                   <p className="text-[10px] text-slate-400 font-mono italic">ID: {id.slice(0,8)}...</p>
                 </div>
               </div>
             ))}
          </div>
        </aside>

        {/* MESAJ PENCERESİ */}
        <main className={`flex-1 flex flex-col bg-[#e5ddd5] relative ${view !== 'chat-detail' ? 'hidden md:flex' : 'flex'}`}>
          <div className="flex-1 overflow-y-auto p-4 space-y-3 custom-sb">
            {messages.map((msg) => {
              const isMe = msg.uid === user.uid;
              return (
                <div key={msg.id} className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}>
                  <div className={`max-w-[85%] p-2.5 rounded-xl shadow-sm relative ${isMe ? 'bg-[#dcf8c6] rounded-tr-none' : 'bg-white rounded-tl-none'}`}>
                    {!isMe && <p className="text-[10px] font-bold text-emerald-700 mb-1">{contacts[msg.uid] || msg.senderName}</p>}
                    <p className="text-sm text-slate-800 leading-tight">{msg.text}</p>
                    <div className="text-[8px] text-right mt-1 opacity-40 font-bold italic">
                      {msg.createdAt?.seconds ? new Date(msg.createdAt.seconds * 1000).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : '...'}
                    </div>
                  </div>
                </div>
              );
            })}
            <div ref={scrollRef} />
          </div>

          <footer className="p-3 bg-white/50 backdrop-blur-md">
            <form onSubmit={(e) => {
              e.preventDefault();
              if(!newMessage.trim()) return;
              addDoc(collection(db, 'artifacts', appId, 'public', 'data', `msgs_${activeChat.id}`), {
                text: newMessage, uid: user.uid, senderName: myProfile.name, createdAt: serverTimestamp()
              });
              setNewMessage('');
            }} className="flex gap-2 max-w-4xl mx-auto">
              <input className="flex-1 bg-white rounded-full px-5 py-2.5 text-sm outline-none shadow-sm focus:ring-2 ring-emerald-500 transition-all" placeholder="Mesaj yazın..." value={newMessage} onChange={e => setNewMessage(e.target.value)} />
              <button type="submit" className="bg-emerald-600 text-white w-12 h-12 rounded-full flex items-center justify-center shadow-lg active:scale-90 hover:bg-emerald-700 transition-all"><Send size={20}/></button>
            </form>
          </footer>
        </main>
      </div>

      {/* AYARLAR */}
      {showSettings && (
        <div className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md rounded-3xl overflow-hidden shadow-2xl scale-in-center">
            <div className="bg-emerald-600 p-5 text-white flex justify-between items-center">
              <h2 className="font-bold flex items-center gap-2"><Settings size={20}/> Profil & Rehber</h2>
              <X className="cursor-pointer hover:rotate-90 transition-transform" onClick={() => setShowSettings(false)} />
            </div>
            <div className="p-6 space-y-6 max-h-[70vh] overflow-y-auto custom-sb">
              <div className="space-y-2">
                <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">Senin Adın</label>
                <div className="flex gap-2">
                  <input className="flex-1 border rounded-xl px-4 py-2 outline-none focus:ring-2 ring-emerald-500 transition-all" value={myProfile.name} onChange={e => setMyProfile({...myProfile, name: e.target.value})} />
                  <button onClick={() => setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'profile', 'info'), {name: myProfile.name})} className="bg-emerald-600 text-white p-2.5 rounded-xl hover:bg-emerald-700 transition-colors"><Save size={20}/></button>
                </div>
                <div className="p-2 bg-slate-50 border border-dashed rounded text-[10px] text-slate-400 break-all font-mono">SENİN ID: {user.uid}</div>
              </div>
              <div className="space-y-2 pt-4 border-t">
                <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">Yeni Kişi Ekle</label>
                <input id="cid" className="w-full border rounded-xl px-4 py-2 text-xs outline-none mb-1 focus:ring-2 ring-slate-400" placeholder="Arkadaşının ID Kodu" />
                <input id="cname" className="w-full border rounded-xl px-4 py-2 text-xs outline-none focus:ring-2 ring-slate-400" placeholder="Ona vereceğin isim" />
                <button onClick={() => {
                  const id = document.getElementById('cid').value;
                  const name = document.getElementById('cname').value;
                  if(!id || !name) return;
                  setDoc(doc(db, 'artifacts', appId, 'users', user.uid, 'contacts', id), {name});
                  document.getElementById('cid').value = '';
                  document.getElementById('cname').value = '';
                  alert("Rehbere eklendi!");
                }} className="w-full bg-slate-800 text-white py-3 rounded-xl font-bold mt-2 hover:bg-slate-900 transition-colors">Kişiyi Kaydet</button>
              </div>
            </div>
            <button onClick={() => setShowSettings(false)} className="w-full py-4 text-emerald-700 font-bold border-t bg-slate-50 hover:bg-slate-100 transition-colors uppercase text-xs">Kapat</button>
          </div>
        </div>
      )}

      <style>{`
        .custom-sb::-webkit-scrollbar { width: 4px; }
        .custom-sb::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 10px; }
        .scale-in-center { animation: scale-in-center 0.2s cubic-bezier(0.250, 0.460, 0.450, 0.940) both; }
        @keyframes scale-in-center { 0% { transform: scale(0.95); opacity: 0; } 100% { transform: scale(1); opacity: 1; } }
      `}</style>
    </div>
  );
}
