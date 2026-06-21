#!/usr/bin/env python3
"""
Flask Backend for AI Face Verification Web App
Detects and matches faces against registered reference images stored in 'refuploads/'.
Dynamically monitors the upload directory and caches face embeddings in real-time.
"""

import os
import io
import sys
import base64
import time
import torch
import numpy as np
from PIL import Image
from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from facenet_pytorch import MTCNN, InceptionResnetV1, extract_face

app = Flask(__name__)
# Enable CORS for the Next.js frontend running on port 3000
CORS(app, resources={r"/api/*": {"origins": ["http://localhost:3000", "http://127.0.0.1:3000"]}})

REF_DIR = "refuploads"
if not os.path.exists(REF_DIR):
    os.makedirs(REF_DIR)

# Device Configuration
def get_device():
    if torch.cuda.is_available():
        return torch.device("cuda")
    elif torch.backends.mps.is_available():
        return torch.device("mps")
    return torch.device("cpu")

device = get_device()
# Workaround for MPS pooling bug: run face detection (MTCNN) on CPU, recognition (ResNet) on GPU
detection_device = torch.device("cpu") if device.type == "mps" else device

print(f"[*] Backend device configuration:")
print(f"    - Embedding Extraction Device: {device}")
print(f"    - Face Detection Device: {detection_device}")

# Model Initializations
print("[*] Initializing neural network models...")
mtcnn = MTCNN(
    image_size=160,
    margin=10,
    min_face_size=40,
    thresholds=[0.6, 0.7, 0.7],
    device=detection_device,
    keep_all=True  # Support multiple face detections in video stream
)
resnet = InceptionResnetV1(pretrained='vggface2').eval().to(device)
print("[+] Neural network models loaded successfully.")

# Global Face Embedding Database Cache
embeddings_cache = {}  # filename -> { mtime, name, embedding }

def update_embeddings_cache():
    """Checks the 'refuploads/' directory and syncs memory cache with files on disk."""
    if not os.path.exists(REF_DIR):
        os.makedirs(REF_DIR)
        
    current_files = os.listdir(REF_DIR)
    
    # 1. Clean up stale entries in cache
    for cached_file in list(embeddings_cache.keys()):
        if cached_file not in current_files:
            print(f"[*] Removing '{cached_file}' from memory database cache.")
            del embeddings_cache[cached_file]
            
    # 2. Add or update cache entries for files on disk
    for file in current_files:
        if file.lower().endswith(('.jpg', '.jpeg', '.png')):
            path = os.path.join(REF_DIR, file)
            try:
                mtime = os.path.getmtime(path)
                # If file not in cache or was modified since last load
                if file not in embeddings_cache or embeddings_cache[file]['mtime'] < mtime:
                    print(f"[*] Extracting embedding for reference file: '{file}'")
                    img = Image.open(path).convert('RGB')
                    boxes, _ = mtcnn.detect(img)
                    
                    if boxes is not None and len(boxes) > 0:
                        # Extract the largest face box
                        if len(boxes) > 1:
                            areas = [(b[2] - b[0]) * (b[3] - b[1]) for b in boxes]
                            best_idx = np.argmax(areas)
                            ref_box = boxes[best_idx]
                        else:
                            ref_box = boxes[0]
                            
                        face_tensor = extract_face(img, ref_box, image_size=160, margin=10)
                        with torch.no_grad():
                            embedding = resnet(face_tensor.unsqueeze(0).to(device)).detach().cpu()
                            # Unit-normalize embedding
                            embedding = embedding / embedding.norm(dim=-1, keepdim=True)
                            
                        name_without_ext = os.path.splitext(file)[0]
                        display_name = name_without_ext.replace('_', ' ')
                        
                        embeddings_cache[file] = {
                            'mtime': mtime,
                            'name': display_name,
                            'embedding': embedding
                        }
                        print(f"[+] Successfully cached embedding for '{display_name}'.")
                    else:
                        print(f"[!] Warning: No face detected in reference image '{file}'. File ignored.")
            except Exception as e:
                print(f"[!] Error processing reference image '{file}': {e}")

# Initial cache synchronization on startup
print("[*] Loading reference face database...")
update_embeddings_cache()
print(f"[+] Active database contains {len(embeddings_cache)} verified identities.")

# --- API ROUTES ---

@app.route('/api/references', methods=['GET'])
def get_references():
    """Returns a list of all currently registered face identities."""
    update_embeddings_cache()
    refs = []
    for filename, data in embeddings_cache.items():
        refs.append({
            'name': data['name'],
            'filename': filename
        })
    return jsonify(refs)

@app.route('/api/reference-image/<filename>', methods=['GET'])
def get_reference_image(filename):
    """Serves the raw reference image directly from the uploads folder."""
    return send_from_directory(REF_DIR, filename)

@app.route('/api/upload', methods=['POST'])
def upload_reference():
    """Validates the uploaded file, saves it to disk, and updates the cache."""
    if 'file' not in request.files:
        return jsonify({'error': 'No file uploaded'}), 400
        
    file = request.files['file']
    name = request.form.get('name', '').strip()
    
    if not file or not name:
        return jsonify({'error': 'Missing file or name parameters'}), 400
        
    # Format name into a URL-friendly filename (e.g. John Doe -> John_Doe.jpg)
    safe_name = name.replace(' ', '_').replace('/', '_').replace('\\', '_')
    _, ext = os.path.splitext(file.filename)
    if not ext:
        ext = '.jpg'  # Fallback
    filename = f"{safe_name}{ext.lower()}"
    filepath = os.path.join(REF_DIR, filename)
    
    try:
        # Read file stream to check if it contains a valid face
        file_bytes = file.read()
        pil_img = Image.open(io.BytesIO(file_bytes)).convert('RGB')
        
        # Verify that MTCNN can detect a face
        boxes, _ = mtcnn.detect(pil_img)
        if boxes is None or len(boxes) == 0:
            return jsonify({'error': 'No face detected in the image. Please upload a clear photo of a single face.'}), 400
            
        # Save the file to disk
        with open(filepath, 'wb') as f:
            f.write(file_bytes)
            
        # Trigger cache update immediately
        update_embeddings_cache()
        
        return jsonify({
            'success': True, 
            'name': name,
            'filename': filename
        })
        
    except Exception as e:
        return jsonify({'error': f'Failed to process file: {str(e)}'}), 500

@app.route('/api/references/<filename>', methods=['DELETE'])
def delete_reference(filename):
    """Deletes the reference image from disk and updates the cache."""
    filepath = os.path.join(REF_DIR, filename)
    if not os.path.exists(filepath):
        return jsonify({'error': 'File not found'}), 404
        
    try:
        os.remove(filepath)
        # Update cache immediately
        update_embeddings_cache()
        return jsonify({'success': True, 'message': f"Deleted {filename}"})
    except Exception as e:
        return jsonify({'error': f"Failed to delete: {str(e)}"}), 500

@app.route('/api/verify', methods=['POST'])
def verify_frame():
    """Receives camera frame, runs face detection, matches against references."""
    # Synchronize database cache with disk changes dynamically
    update_embeddings_cache()
    
    data = request.get_json()
    if not data or 'image' not in data:
        return jsonify({'error': 'Missing base64 frame'}), 400
        
    try:
        # Decode base64 image
        header, encoded = data['image'].split(',', 1)
        image_data = base64.b64decode(encoded)
        pil_frame = Image.open(io.BytesIO(image_data)).convert('RGB')
        
        # Run MTCNN detection (runs on CPU to bypass MPS interpolation bugs)
        boxes, probs = mtcnn.detect(pil_frame)
        
        verified_faces = []
        
        # Distance Threshold
        threshold = 0.90
        
        if boxes is not None and len(boxes) > 0:
            for idx, box in enumerate(boxes):
                try:
                    # Crop face from frame
                    face_crop = extract_face(pil_frame, box, image_size=160, margin=10)
                    
                    # Compute embedding on target device (MPS/CUDA/CPU)
                    with torch.no_grad():
                        live_emb = resnet(face_crop.unsqueeze(0).to(device)).detach().cpu()
                        live_emb = live_emb / live_emb.norm(dim=-1, keepdim=True)
                        
                    # Find closest match in cached embedding database
                    best_match = None
                    min_distance = 999.0
                    
                    for filename, ref_data in embeddings_cache.items():
                        ref_emb = ref_data['embedding']
                        # Calculate Euclidean distance between unit vectors
                        dist = torch.dist(ref_emb, live_emb).item()
                        
                        if dist < min_distance:
                            min_distance = dist
                            best_match = ref_data['name']
                            
                    # Calculate similarity score percentage
                    similarity = max(0.0, 100.0 * (1.0 - (min_distance / 1.3)))
                    
                    if min_distance < threshold and best_match:
                        status = "VERIFIED"
                        name = best_match
                    else:
                        status = "UNAUTHORIZED"
                        name = "Unknown"
                        
                    verified_faces.append({
                        'box': box.tolist(),  # [x0, y0, x1, y1]
                        'status': status,
                        'name': name,
                        'similarity': round(similarity, 1)
                    })
                except Exception as e:
                    # Skip face if crop or network inference fails
                    continue
                    
        return jsonify({
            'faces': verified_faces,
            'device': str(device).upper(),
            'database_size': len(embeddings_cache)
        })
        
    except Exception as e:
        return jsonify({'error': f'Verification failed: {str(e)}'}), 500

if __name__ == '__main__':
    # Run backend on port 5001 to avoid conflicts with Next.js running on 3000
    app.run(host='0.0.0.0', port=5001, debug=True)
