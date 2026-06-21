"use client";

import { useEffect, useRef, useState } from "react";

interface FaceReference {
  name: string;
  filename: string;
}

interface DetectedFace {
  box: [number, number, number, number];
  status: "VERIFIED" | "UNAUTHORIZED";
  name: string;
  similarity: number;
}

interface VerificationResponse {
  faces: DetectedFace[];
  device: string;
  database_size: number;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const captureCanvasRef = useRef<HTMLCanvasElement>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement>(null);

  // App States
  const [references, setReferences] = useState<FaceReference[]>([]);
  const [loadingRefs, setLoadingRefs] = useState<boolean>(true);
  const [uploadName, setUploadName] = useState<string>("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [cameraActive, setCameraActive] = useState<boolean>(false);
  const [systemDevice, setSystemDevice] = useState<string>("CPU");
  const [verifiedStatus, setVerifiedStatus] = useState<"SCANNING" | "VERIFIED" | "UNAUTHORIZED" | "NO_TARGET">("SCANNING");
  const [verifiedName, setVerifiedName] = useState<string>("");

  // Backend Base URL
  const BACKEND_URL = "http://localhost:5001";

  // Fetch references from the backend
  const fetchReferences = async () => {
    try {
      const res = await fetch(`${BACKEND_URL}/api/references`);
      if (res.ok) {
        const data = await res.json();
        setReferences(data);
      }
    } catch (err) {
      console.error("Failed to load references:", err);
      setErrorMsg("Backend server offline. Make sure 'server.py' is running on port 5001.");
    } finally {
      setLoadingRefs(false);
    }
  };

  // Initial setup
  useEffect(() => {
    fetchReferences();
    
    // Start video stream
    let activeStream: MediaStream | null = null;
    navigator.mediaDevices
      .getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 } } })
      .then((stream) => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          activeStream = stream;
          setCameraActive(true);
        }
      })
      .catch((err) => {
        console.error("Camera access failed:", err);
        setErrorMsg(`Failed to access camera: ${err.message || err}. Check browser and system settings.`);
        setCameraActive(false);
      });

    return () => {
      if (activeStream) {
        activeStream.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  // Frame Capture and Verification loop
  useEffect(() => {
    if (!cameraActive) return;

    let intervalId: NodeJS.Timeout;

    const captureAndVerify = async () => {
      const video = videoRef.current;
      const captureCanvas = captureCanvasRef.current;
      const overlayCanvas = overlayCanvasRef.current;

      if (!video || !captureCanvas || !overlayCanvas) return;

      const captureCtx = captureCanvas.getContext("2d");
      const overlayCtx = overlayCanvas.getContext("2d");

      if (!captureCtx || !overlayCtx || video.readyState !== video.HAVE_ENOUGH_DATA) {
        return;
      }

      // Draw the video frame to our hidden capture canvas
      captureCtx.drawImage(video, 0, 0, captureCanvas.width, captureCanvas.height);

      // Convert captured frame to base64 JPEG
      const imageDataUrl = captureCanvas.toDataURL("image/jpeg", 0.7);

      try {
        const res = await fetch(`${BACKEND_URL}/api/verify`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ image: imageDataUrl }),
        });

        if (!res.ok) throw new Error("Verification API failed");

        const data: VerificationResponse = await res.json();
        setSystemDevice(data.device);

        // Clear the canvas
        overlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

        // Update overall verification status
        if (data.faces.length === 0) {
          setVerifiedStatus("NO_TARGET");
          setVerifiedName("");
        } else {
          // If any face is verified, prioritize showing verified access
          const verifiedFace = data.faces.find((f) => f.status === "VERIFIED");
          if (verifiedFace) {
            setVerifiedStatus("VERIFIED");
            setVerifiedName(verifiedFace.name);
          } else {
            setVerifiedStatus("UNAUTHORIZED");
            setVerifiedName("ACCESS DENIED");
          }

          // Draw bounding boxes on the overlay canvas
          data.faces.forEach((face) => {
            const [x0, y0, x1, y1] = face.box;
            const w = x1 - x0;
            const h = y1 - y0;

            // Mirror the x-coordinates mathematically to align with the mirrored video element
            const mirroredX0 = overlayCanvas.width - x1;
            const mirroredX1 = overlayCanvas.width - x0;

            const isVerified = face.status === "VERIFIED";
            const color = isVerified ? "#00ff66" : "#ff3366";
            const textBg = isVerified ? "rgba(0, 200, 80, 0.85)" : "rgba(220, 20, 60, 0.85)";
            const textLabel = isVerified 
              ? `${face.name.toUpperCase()} (${face.similarity}%)`
              : `UNAUTHORIZED (${face.similarity}%)`;

            // Draw bounding box (very thin)
            overlayCtx.strokeStyle = color + "40"; // 25% opacity
            overlayCtx.lineWidth = 1;
            overlayCtx.strokeRect(mirroredX0, y0, w, h);

            // Draw sci-fi corner brackets
            overlayCtx.strokeStyle = color;
            overlayCtx.lineWidth = 3;
            const bracketLen = Math.min(20, w * 0.15);

            // Top-Left
            overlayCtx.beginPath();
            overlayCtx.moveTo(mirroredX0 + bracketLen, y0);
            overlayCtx.lineTo(mirroredX0, y0);
            overlayCtx.lineTo(mirroredX0, y0 + bracketLen);
            overlayCtx.stroke();

            // Top-Right
            overlayCtx.beginPath();
            overlayCtx.moveTo(mirroredX1 - bracketLen, y0);
            overlayCtx.lineTo(mirroredX1, y0);
            overlayCtx.lineTo(mirroredX1, y0 + bracketLen);
            overlayCtx.stroke();

            // Bottom-Left
            overlayCtx.beginPath();
            overlayCtx.moveTo(mirroredX0 + bracketLen, y1);
            overlayCtx.lineTo(mirroredX0, y1);
            overlayCtx.lineTo(mirroredX0, y1 - bracketLen);
            overlayCtx.stroke();

            // Bottom-Right
            overlayCtx.beginPath();
            overlayCtx.moveTo(mirroredX1 - bracketLen, y1);
            overlayCtx.lineTo(mirroredX1, y1);
            overlayCtx.lineTo(mirroredX1, y1 - bracketLen);
            overlayCtx.stroke();

            // Draw tag pill
            overlayCtx.fillStyle = textBg;
            overlayCtx.font = "bold 11px system-ui, sans-serif";
            const textWidth = overlayCtx.measureText(textLabel).width;

            // Draw label box background
            overlayCtx.fillRect(mirroredX0, y0 - 24, textWidth + 12, 24);
            
            // Draw text
            overlayCtx.fillStyle = "#ffffff";
            overlayCtx.fillText(textLabel, mirroredX0 + 6, y0 - 8);
          });
        }
      } catch (err) {
        console.error("Frame verification loop error:", err);
      }
    };

    // Poll verification every 250ms (4 FPS)
    intervalId = setInterval(captureAndVerify, 250);

    return () => clearInterval(intervalId);
  }, [cameraActive, references]);

  // Handle file uploading
  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !uploadName.trim()) {
      setErrorMsg("Please specify a name and choose an image.");
      return;
    }

    setUploading(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    const formData = new FormData();
    formData.append("file", selectedFile);
    formData.append("name", uploadName.trim());

    try {
      const res = await fetch(`${BACKEND_URL}/api/upload`, {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to upload reference image.");
      }

      setSuccessMsg(`Successfully registered '${uploadName.trim()}'!`);
      setUploadName("");
      setSelectedFile(null);
      // Reset file input
      const fileInput = document.getElementById("file-input") as HTMLInputElement;
      if (fileInput) fileInput.value = "";
      
      // Refresh list
      fetchReferences();
    } catch (err: any) {
      setErrorMsg(err.message || "Upload failed. Try again.");
    } finally {
      setUploading(false);
    }
  };

  // Handle reference deletion
  const handleDelete = async (filename: string, name: string) => {
    if (!confirm(`Are you sure you want to delete the registered identity for '${name}'?`)) {
      return;
    }

    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const res = await fetch(`${BACKEND_URL}/api/references/${filename}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.error || "Failed to delete reference.");
      }

      setSuccessMsg(`Successfully deleted '${name}' from database.`);
      fetchReferences();
    } catch (err: any) {
      setErrorMsg(err.message || "Failed to delete reference.");
    }
  };

  // Helper colors for the overall system status HUD panel
  const getStatusTheme = () => {
    switch (verifiedStatus) {
      case "VERIFIED":
        return {
          colorClass: "text-emerald-400",
          borderClass: "border-emerald-500/40 shadow-emerald-500/10",
          bgClass: "bg-emerald-500/10",
          text: "VERIFIED ACCESS",
        };
      case "UNAUTHORIZED":
        return {
          colorClass: "text-rose-400",
          borderClass: "border-rose-500/40 shadow-rose-500/10",
          bgClass: "bg-rose-500/10",
          text: "UNAUTHORIZED TARGET",
        };
      case "NO_TARGET":
        return {
          colorClass: "text-zinc-400",
          borderClass: "border-zinc-700 shadow-transparent",
          bgClass: "bg-zinc-800/10",
          text: "NO FACE DETECTED",
        };
      default:
        return {
          colorClass: "text-cyan-400",
          borderClass: "border-cyan-500/40 shadow-cyan-500/10",
          bgClass: "bg-cyan-500/10",
          text: "SCANNING FEED...",
        };
    }
  };

  const statusTheme = getStatusTheme();

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col font-sans select-none antialiased">
      {/* Top Header */}
      <header className="w-full h-16 bg-neutral-900/80 backdrop-blur-md border-b border-neutral-800/80 flex items-center justify-between px-6 md:px-12 sticky top-0 z-50">
        <div className="flex items-center gap-3">
          <span className="w-3 h-3 bg-cyan-400 rounded-full animate-pulse shadow-[0_0_10px_#22d3ee]"></span>
          <h1 className="text-sm md:text-base font-semibold tracking-widest text-neutral-200">
            SECURE BIOMETRIC FACIAL IDENTIFICATION
          </h1>
        </div>
        <div className="text-xs text-cyan-400/80 font-mono tracking-wider hidden sm:block">
          DEVICE: {systemDevice.toUpperCase()}
        </div>
      </header>

      {/* Main Body */}
      <main className="flex-1 w-full max-w-7xl mx-auto p-4 md:p-8 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Diagnostics, Upload and Database List (5 cols) */}
        <section className="lg:col-span-5 flex flex-col gap-6 w-full">
          {/* Notification Alerts */}
          {errorMsg && (
            <div className="p-4 bg-rose-950/60 border border-rose-800/60 text-rose-200 text-sm rounded-xl animate-fade-in flex items-center gap-3">
              <span className="w-2 h-2 bg-rose-500 rounded-full shrink-0"></span>
              <span>{errorMsg}</span>
            </div>
          )}
          {successMsg && (
            <div className="p-4 bg-emerald-950/60 border border-emerald-800/60 text-emerald-200 text-sm rounded-xl animate-fade-in flex items-center gap-3">
              <span className="w-2 h-2 bg-emerald-500 rounded-full shrink-0"></span>
              <span>{successMsg}</span>
            </div>
          )}

          {/* Upload Face Section */}
          <div className="bg-neutral-900/40 backdrop-blur-lg border border-neutral-800/80 rounded-2xl p-6 shadow-xl flex flex-col gap-4">
            <h2 className="text-sm font-semibold tracking-wider text-neutral-400 uppercase">
              REGISTER NEW REFERENCE IDENTITY
            </h2>
            <form onSubmit={handleUpload} className="flex flex-col gap-4">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-neutral-400 font-medium">Full Name</label>
                <input
                  type="text"
                  placeholder="e.g. John Doe"
                  value={uploadName}
                  onChange={(e) => setUploadName(e.target.value)}
                  className="px-4 py-2.5 bg-neutral-950 border border-neutral-800 rounded-xl focus:outline-none focus:border-cyan-500/50 text-sm text-neutral-200 transition-colors"
                  disabled={uploading}
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-xs text-neutral-400 font-medium">Reference Image</label>
                <div className="relative border border-dashed border-neutral-800 hover:border-neutral-700 transition-colors rounded-xl bg-neutral-950/60 flex items-center justify-center p-6 text-center cursor-pointer min-h-[100px]">
                  <input
                    id="file-input"
                    type="file"
                    accept="image/*"
                    onChange={(e) => setSelectedFile(e.target.files ? e.target.files[0] : null)}
                    className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                    disabled={uploading}
                  />
                  <div className="flex flex-col items-center gap-2">
                    <span className="text-xs text-neutral-300 font-medium">
                      {selectedFile ? selectedFile.name : "Select or drag face photo"}
                    </span>
                    <span className="text-[10px] text-neutral-500 font-mono">
                      PNG, JPG, or JPEG
                    </span>
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={uploading || !selectedFile || !uploadName.trim()}
                className={`w-full py-3 rounded-xl text-xs font-semibold tracking-wider uppercase transition-all duration-200 flex items-center justify-center gap-2 ${
                  uploading || !selectedFile || !uploadName.trim()
                    ? "bg-neutral-800 text-neutral-500 cursor-not-allowed"
                    : "bg-cyan-500 hover:bg-cyan-400 text-neutral-950 shadow-[0_0_15px_rgba(6,182,212,0.3)]"
                }`}
              >
                {uploading ? (
                  <>
                    <span className="w-4 h-4 border-2 border-neutral-950 border-t-transparent rounded-full animate-spin"></span>
                    VERIFYING FACE AND SAVING...
                  </>
                ) : (
                  "REGISTER TARGET"
                )}
              </button>
            </form>
          </div>

          {/* Registered Database List Section */}
          <div className="bg-neutral-900/40 backdrop-blur-lg border border-neutral-800/80 rounded-2xl p-6 shadow-xl flex flex-col gap-4">
            <h2 className="text-sm font-semibold tracking-wider text-neutral-400 uppercase flex items-center justify-between">
              <span>REGISTERED IDENTITIES</span>
              <span className="text-xs font-mono font-medium px-2 py-0.5 bg-neutral-950 rounded border border-neutral-800 text-neutral-400">
                {references.length} TOTAL
              </span>
            </h2>

            {loadingRefs ? (
              <div className="flex flex-col items-center justify-center py-10 gap-3">
                <span className="w-6 h-6 border-2 border-cyan-500 border-t-transparent rounded-full animate-spin"></span>
                <span className="text-xs text-neutral-500">Querying database...</span>
              </div>
            ) : references.length === 0 ? (
              <div className="text-center py-10 border border-dashed border-neutral-800/60 rounded-xl">
                <p className="text-xs text-neutral-500">No identities registered yet.</p>
                <p className="text-[10px] text-neutral-600 mt-1">Upload a face photo on the panel above to begin.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3 max-h-[320px] overflow-y-auto pr-1">
                {references.map((ref) => (
                  <div
                    key={ref.filename}
                    className="p-3 bg-neutral-950/80 border border-neutral-800/60 rounded-xl flex items-center justify-between hover:border-neutral-700/80 transition-colors"
                  >
                    <div className="flex items-center gap-3 overflow-hidden">
                      <img
                        src={`${BACKEND_URL}/api/reference-image/${ref.filename}`}
                        alt={ref.name}
                        className="w-10 h-10 object-cover rounded-lg border border-neutral-800 bg-neutral-900"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="%23525252" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
                        }}
                      />
                      <span className="text-xs font-semibold truncate text-neutral-200">
                        {ref.name}
                      </span>
                    </div>
                    <button
                      onClick={() => handleDelete(ref.filename, ref.name)}
                      className="p-2 hover:bg-rose-950/40 text-neutral-500 hover:text-rose-400 rounded-lg transition-colors shrink-0"
                      title="Delete Identity"
                    >
                      <svg
                        xmlns="http://www.w3.org/2000/svg"
                        width="14"
                        height="14"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M3 6h18" />
                        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                        <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
                      </svg>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Right Column: View-Only Camera Interface (7 cols) */}
        <section className="lg:col-span-7 flex flex-col gap-6 w-full">
          {/* Main Webcam Box */}
          <div className="bg-neutral-900/40 backdrop-blur-lg border border-neutral-800/80 rounded-2xl p-6 shadow-xl flex flex-col gap-5 items-center w-full">
            <h2 className="text-sm font-semibold tracking-wider text-neutral-400 uppercase w-full text-left">
              REAL-TIME CAMERA MONITOR
            </h2>
            
            {/* Aspect container for camera video */}
            <div className="relative overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-950 w-full max-w-[640px] aspect-[4/3] shadow-2xl">
              {/* Hidden capture canvas (640x480 resolution) */}
              <canvas
                ref={captureCanvasRef}
                width={640}
                height={480}
                className="hidden"
              />

              {/* Mirrored webcam stream - always in DOM so ref is never null */}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                className={`w-full h-full object-cover scale-x-[-1] ${cameraActive ? "block" : "hidden"}`}
              />
              
              {/* Overlay Canvas for face tracking brackets and status labels */}
              <canvas
                ref={overlayCanvasRef}
                width={640}
                height={480}
                className={`absolute inset-0 w-full h-full pointer-events-none ${cameraActive ? "block" : "hidden"}`}
              />

              {!cameraActive && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-neutral-950">
                  <span className="w-8 h-8 border-2 border-neutral-800 border-t-neutral-600 rounded-full animate-spin"></span>
                  <span className="text-xs text-neutral-500 font-mono">
                    AWAITING SYSTEM CAMERA STREAM...
                  </span>
                </div>
              )}
            </div>

            {/* Live Stats Overlay Status Pill */}
            <div className={`w-full p-4 rounded-xl border ${statusTheme.borderClass} ${statusTheme.bgClass} flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-lg transition-all duration-300`}>
              <div className="flex flex-col">
                <span className="text-[10px] text-neutral-500 uppercase tracking-widest font-mono">
                  FEED STATE STATUS
                </span>
                <span className={`text-sm font-black tracking-wider ${statusTheme.colorClass} transition-colors duration-300`}>
                  {statusTheme.text}
                </span>
              </div>
              
              {verifiedStatus === "VERIFIED" && (
                <div className="flex flex-col sm:items-end">
                  <span className="text-[10px] text-neutral-500 uppercase tracking-widest font-mono">
                    IDENTIFIED OPERATOR
                  </span>
                  <span className="text-sm font-extrabold text-neutral-100">
                    {verifiedName}
                  </span>
                </div>
              )}

              {verifiedStatus === "UNAUTHORIZED" && (
                <div className="flex flex-col sm:items-end">
                  <span className="text-[10px] text-neutral-500 uppercase tracking-widest font-mono">
                    SECURITY LEVEL
                  </span>
                  <span className="text-sm font-extrabold text-rose-500">
                    RESTRICTED ACCESS
                  </span>
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
